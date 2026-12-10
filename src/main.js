const { app, BrowserWindow, ipcMain, session, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { spawn } = require('child_process');

// ---------- Datenschutz: Chromium-Hintergrunddienste abschalten ----------
// Electron enthält keine Google-Dienste (kein Google-Login, kein Sync, kein Safe Browsing).
// Zusätzlich schalten wir alles ab, was im Hintergrund nach Hause telefonieren könnte.
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('disable-breakpad');
app.commandLine.appendSwitch('no-pings');
app.commandLine.appendSwitch('disable-features',
  'AutofillServerCommunication,MediaRouter,OptimizationHints,Translate,InterestFeedContentSuggestions,PrivacySandboxSettings4,FedCm,SpareRendererForSitePerProcess');
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
app.setName('THHO Browser');
// Testmodus: eigenes, leeres Profil, damit Tests nie echte Daten anfassen
if (process.env.THHO_SCREENSHOT) app.setPath('userData', process.env.THHO_PROFILE || path.join(require('os').tmpdir(), 'thho-test-profile'));

const PARTITION = 'persist:thho';
const UA_SUFFIX_RE = /\s(Electron|thho-browser|THHO Browser)\/[\d.]+/g;
const PINNED = { url: 'https://thho.site', name: 'THHO', pinned: true };
const DEFAULT_SITES = ['https://www.youtube.com', 'https://discord.com/app', 'https://github.com', 'https://www.twitch.tv', 'https://www.wikipedia.org'];
const VPN_COUNTRIES = {
  de: 'Deutschland', nl: 'Niederlande', ch: 'Schweiz', at: 'Österreich', se: 'Schweden',
  fi: 'Finnland', no: 'Norwegen', fr: 'Frankreich', gb: 'Großbritannien', us: 'USA', ca: 'Kanada', ro: 'Rumänien',
};
// THHO Konto-Server (für Anmeldung auf mehreren PCs)
const API = process.env.THHO_API || 'https://api.thho.win';

let win = null;
let blocker = null;

// ---------- Speicher (lokal auf diesem PC) ----------
const storeFile = () => path.join(app.getPath('userData'), 'thho-store.json');
const DEFAULT_SETTINGS = { restoreTabs: true, suggestions: true };
let store = {
  stats: { trackers: 0, ads: 0 },
  history: [],              // { url, title, ts }
  settings: { ...DEFAULT_SETTINGS },
  savedTabs: { urls: [], active: 0 },
  auth: null,               // { token, name, created } – Cloud-Konto
  downloads: 0,
};
function loadStore() {
  try { store = { ...store, ...JSON.parse(fs.readFileSync(storeFile(), 'utf8')) }; } catch {}
  store.settings = { ...DEFAULT_SETTINGS, ...(store.settings || {}) };
  if (!store.savedTabs || !Array.isArray(store.savedTabs.urls)) store.savedTabs = { urls: [], active: 0 };
}
let saveTimer;
function saveStore(now = false) {
  clearTimeout(saveTimer);
  const write = () => { try { fs.writeFileSync(storeFile(), JSON.stringify(store)); } catch {} };
  if (now) write(); else saveTimer = setTimeout(write, 500);
}

function send(channel, ...args) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args);
}

function accountInfo() {
  const a = store.auth;
  return { loggedIn: !!a, name: a ? a.name : null, created: a ? a.created : null, downloads: store.downloads || 0 };
}

// ---------- Cloud-Konto ----------
async function apiFetch(apiPath, { method = 'GET', token, body } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 12000);
  try {
    const res = await fetch(API + apiPath, {
      method, signal: ctrl.signal,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null; try { data = await res.json(); } catch {}
    return { status: res.status, data };
  } finally { clearTimeout(t); }
}
const OFFLINE = 'Keine Verbindung zum THHO-Konto-Server. Bist du online?';

async function register(name, password) {
  let r; try { r = await apiFetch('/register', { method: 'POST', body: { name, password } }); } catch { return { error: OFFLINE }; }
  if (r.status !== 200) return { error: (r.data && r.data.error) || 'Konto konnte nicht erstellt werden.' };
  store.auth = { token: r.data.token, name: r.data.profile.name, created: r.data.profile.created };
  saveStore(true);
  pushSync(); // lokale Einstellungen/Tabs ins Konto hochladen
  return { ok: true, info: accountInfo() };
}
async function login(name, password) {
  let r; try { r = await apiFetch('/login', { method: 'POST', body: { name, password } }); } catch { return { error: OFFLINE }; }
  if (r.status !== 200) return { error: (r.data && r.data.error) || 'Anmelden hat nicht geklappt.' };
  store.auth = { token: r.data.token, name: r.data.profile.name, created: r.data.profile.created };
  // Einstellungen und Tabs aus dem Konto übernehmen
  try {
    const d = await apiFetch('/data', { token: store.auth.token });
    if (d.status === 200 && d.data && d.data.data) {
      const cd = d.data.data;
      if (cd.settings) store.settings = { ...store.settings, ...cd.settings };
      if (cd.tabs && Array.isArray(cd.tabs.urls)) store.savedTabs = cd.tabs;
    }
  } catch {}
  saveStore(true);
  return { ok: true, info: accountInfo(), settings: store.settings };
}
async function logout() {
  const tok = store.auth && store.auth.token;
  store.auth = null;
  saveStore(true);
  if (tok) { try { await apiFetch('/logout', { method: 'POST', token: tok }); } catch {} }
  return accountInfo();
}
let syncTimer;
function scheduleSync() { if (!store.auth) return; clearTimeout(syncTimer); syncTimer = setTimeout(pushSync, 1500); }
async function pushSync() {
  if (!store.auth) return;
  try { await apiFetch('/data', { method: 'PUT', token: store.auth.token, body: { settings: store.settings, tabs: store.savedTabs } }); } catch {}
}
async function refreshAuth() {
  if (!store.auth) return;
  try {
    const me = await apiFetch('/me', { token: store.auth.token });
    if (me.status === 401) { store.auth = null; saveStore(true); send('account', accountInfo()); return; }
    if (me.status === 200) {
      const d = await apiFetch('/data', { token: store.auth.token });
      if (d.status === 200 && d.data && d.data.data && d.data.data.settings) {
        store.settings = { ...store.settings, ...d.data.data.settings };
        saveStore();
        send('settings', store.settings);
      }
    }
  } catch {}
}

// ---------- Verlauf + Kacheln ----------
function addHistory(url, title) {
  if (!/^https?:/i.test(url)) return;
  const last = store.history[store.history.length - 1];
  if (last && last.url === url && Date.now() - last.ts < 30000) { if (title) last.title = title; return; }
  store.history.push({ url, title: title || url, ts: Date.now() });
  if (store.history.length > 5000) store.history.splice(0, store.history.length - 5000);
  saveStore();
}
function updateHistoryTitle(url, title) {
  for (let i = store.history.length - 1; i >= Math.max(0, store.history.length - 20); i--) {
    if (store.history[i].url === url) { store.history[i].title = title; saveStore(); return; }
  }
}
function hostOf(url) { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } }
function siteName(host) {
  const base = host.split('.').slice(-2, -1)[0] || host;
  return base.charAt(0).toUpperCase() + base.slice(1);
}
function topSites() {
  const counts = new Map();
  for (const h of store.history) {
    const host = hostOf(h.url);
    if (!host || host === 'thho.site' || host.endsWith('duckduckgo.com')) continue;
    const c = counts.get(host) || { n: 0, url: `https://${new URL(h.url).hostname}` };
    c.n++;
    counts.set(host, c);
  }
  const sites = [...counts.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 5)
    .map(([host, c]) => ({ url: c.url, name: siteName(host) }));
  for (const url of DEFAULT_SITES) {
    if (sites.length >= 5) break;
    const host = hostOf(url);
    if (!sites.some((s) => hostOf(s.url) === host)) sites.push({ url, name: siteName(host) });
  }
  return [PINNED, ...sites];
}

// ---------- Suchvorschläge (über DuckDuckGo, respektiert den VPN) ----------
async function suggest(q) {
  q = String(q || '').trim();
  if (!q || !store.settings.suggestions) return [];
  try {
    const ses = session.fromPartition(PARTITION);
    const res = await ses.fetch('https://duckduckgo.com/ac/?q=' + encodeURIComponent(q) + '&kl=wt-wt');
    const arr = await res.json();
    return Array.isArray(arr) ? arr.map((x) => x.phrase).filter(Boolean).slice(0, 8) : [];
  } catch { return []; }
}

// ---------- Werkzeuge (legale Browser-Tools) ----------
async function toolHeaders(url) {
  if (!/^https?:/i.test(url)) return { error: 'Im aktuellen Tab ist keine Webseite offen.' };
  try {
    const ses = session.fromPartition(PARTITION);
    const res = await ses.fetch(url, { method: 'GET' });
    const headers = {};
    res.headers.forEach((v, k) => { headers[k] = v; });
    return { status: res.status, url: res.url, headers };
  } catch (e) { return { error: 'Konnte die Seite nicht laden: ' + e.message }; }
}
async function toolCookies(url) {
  if (!/^https?:/i.test(url)) return [];
  try {
    const ses = session.fromPartition(PARTITION);
    const cs = await ses.cookies.get({ url });
    return cs.map((c) => ({ name: c.name, value: c.value, domain: c.domain, secure: !!c.secure, httpOnly: !!c.httpOnly }));
  } catch { return []; }
}
function toolSetUA(ua) {
  const ses = session.fromPartition(PARTITION);
  ua = String(ua || '').trim();
  if (!ua) { ua = ses.getUserAgent().replace(UA_SUFFIX_RE, ''); }
  ses.setUserAgent(ua);
  app.userAgentFallback = ua;
  return ua;
}

// ---------- Tracker- und Werbeblocker (blockiert nie ganze Seiten) ----------
async function setupBlocker(ses) {
  try {
    const { ElectronBlocker } = require('@ghostery/adblocker-electron');
    const cache = path.join(app.getPath('userData'), 'blocker-engine.bin');
    blocker = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, {
      path: cache,
      read: fs.promises.readFile,
      write: fs.promises.writeFile,
    });
    blocker.enableBlockingInSession(ses);
    blocker.on('request-blocked', (req) => {
      const isTracker = /analytics|track|pixel|beacon|telemetry|metrics|stat/i.test(req.url);
      if (isTracker) store.stats.trackers++; else store.stats.ads++;
      saveStore();
      send('stats', store.stats, req.tabId);
    });
    send('blocker-status', true);
  } catch (err) {
    console.error('Blocker konnte nicht geladen werden:', err.message);
    send('blocker-status', false);
  }
}

// ---------- VPN über Tor ----------
const TOR_PORT = 9055;
let torProc = null;
let vpn = { on: false, country: null };

function torRoot() {
  const candidates = [
    path.join(process.resourcesPath || '', 'tor'),
    path.join(__dirname, '..', 'tor'),
  ];
  return candidates.find((p) => fs.existsSync(path.join(p, 'tor', 'tor.exe')));
}

function stopTor() {
  if (torProc) { torProc.kill(); torProc = null; }
}

function startTor(country) {
  const root = torRoot();
  if (!root) return Promise.resolve({ error: 'Tor fehlt im Ordner "tor".' });
  const dataDir = path.join(app.getPath('userData'), 'tor-data');
  fs.mkdirSync(dataDir, { recursive: true });
  const args = [
    '--SocksPort', String(TOR_PORT),
    '--DataDirectory', dataDir,
    '--GeoIPFile', path.join(root, 'data', 'geoip'),
    '--GeoIPv6File', path.join(root, 'data', 'geoip6'),
    '--ExitNodes', `{${country}}`,
    '--StrictNodes', '1',
    '--Log', 'notice stdout',
  ];
  torProc = spawn(path.join(root, 'tor', 'tor.exe'), args, { windowsHide: true });
  const proc = torProc;
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    proc.stdout.on('data', (d) => {
      const line = d.toString();
      const m = line.match(/Bootstrapped (\d+)%/);
      if (m) send('vpn-progress', Number(m[1]));
      if (line.includes('Bootstrapped 100%')) finish({ ok: true });
    });
    proc.on('exit', () => { if (torProc === proc) torProc = null; finish({ error: 'Tor wurde unerwartet beendet.' }); });
    setTimeout(() => finish({ error: 'Die Verbindung hat zu lange gedauert. Versuch es nochmal.' }), 120000);
  });
}

async function setVpn(on, wanted) {
  const ses = session.fromPartition(PARTITION);
  stopTor();
  if (!on) {
    await ses.setProxy({ mode: 'direct' });
    await ses.closeAllConnections();
    vpn = { on: false, country: null };
    return { ...vpn };
  }
  // Land frei wählbar oder zufällig
  let country;
  if (wanted && wanted !== 'random') {
    if (!VPN_COUNTRIES[wanted]) return { on: false, error: 'Unbekanntes Land.' };
    country = wanted;
  } else {
    const keys = Object.keys(VPN_COUNTRIES);
    country = keys[crypto.randomInt(keys.length)];
  }
  send('vpn-progress', 0);
  const res = await startTor(country);
  if (res.error) { stopTor(); await ses.setProxy({ mode: 'direct' }); vpn = { on: false, country: null }; return { ...vpn, error: res.error }; }
  await ses.setProxy({ proxyRules: `socks5://127.0.0.1:${TOR_PORT}`, proxyBypassRules: '<-loopback>' });
  await ses.closeAllConnections();
  vpn = { on: true, country, countryName: VPN_COUNTRIES[country] };
  return { ...vpn };
}

// ---------- Fenster ----------
function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 500,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: true,
    title: 'THHO Browser',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
      spellcheck: false,
    },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('maximize', () => send('maximized', true));
  win.on('unmaximize', () => send('maximized', false));

  // Nur zum Testen: Bildschirmfoto speichern und beenden
  if (process.env.THHO_SCREENSHOT) {
    setTimeout(async () => {
      if (process.env.THHO_JS) await win.webContents.executeJavaScript(process.env.THHO_JS);
      if (process.env.THHO_URL) {
        await win.webContents.executeJavaScript(`document.querySelector('webview.active').loadURL(${JSON.stringify(process.env.THHO_URL)})`);
      }
      await new Promise((r) => setTimeout(r, Number(process.env.THHO_WAIT || 1500)));
      const img = await win.capturePage();
      fs.writeFileSync(process.env.THHO_SCREENSHOT, img.toPNG());
      app.quit();
    }, 5000);
  }
}

app.whenReady().then(async () => {
  loadStore();
  const ses = session.fromPartition(PARTITION);

  // Electron/App-Namen aus dem User-Agent entfernen, damit Seiten normal funktionieren
  const ua = ses.getUserAgent().replace(UA_SUFFIX_RE, '');
  ses.setUserAgent(ua);
  app.userAgentFallback = ua;

  // "Do Not Track" + "Global Privacy Control" an alle Seiten senden
  ses.webRequest.onBeforeSendHeaders((details, cb) => {
    details.requestHeaders['DNT'] = '1';
    details.requestHeaders['Sec-GPC'] = '1';
    cb({ requestHeaders: details.requestHeaders });
  });

  // Kamera, Mikro, Standort... standardmäßig ablehnen, außer Vollbild/Zwischenablage
  ses.setPermissionRequestHandler((_wc, permission, cb) => {
    cb(['fullscreen', 'clipboard-sanitized-write'].includes(permission));
  });

  // Downloads: unbegrenzt, mit oder ohne Konto
  ses.on('will-download', (_e, item) => {
    store.downloads = (store.downloads || 0) + 1;
    saveStore();
    item.setSavePath(path.join(app.getPath('downloads'), item.getFilename()));
    item.once('done', (_ev, state) => send('download', item.getFilename(), state, accountInfo()));
  });

  createWindow();
  setupBlocker(ses);
  refreshAuth();
});

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;
  // Popups / target=_blank als neuen Tab öffnen
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) send('open-tab', url);
    return { action: 'deny' };
  });
  // Verlauf
  contents.on('did-navigate', (_ev, url) => addHistory(url, contents.getTitle()));
  contents.on('did-navigate-in-page', (_ev, url, isMain) => { if (isMain) addHistory(url, contents.getTitle()); });
  contents.on('page-title-updated', (_ev, title) => updateHistoryTitle(contents.getURL(), title));
  // Tastenkürzel auch dann, wenn eine Webseite den Fokus hat
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const k = input.key.toLowerCase();
    let action = null;
    if (input.control && k === 't') action = 'newtab';
    else if (input.control && k === 'w') action = 'closetab';
    else if (input.control && k === 'l') action = 'focusurl';
    else if (input.control && k === 'h') action = 'history';
    else if (input.control && k === 'tab') action = 'nexttab';
    else if (k === 'f5' || (input.control && k === 'r')) action = 'reload';
    else if (input.alt && k === 'arrowleft') action = 'back';
    else if (input.alt && k === 'arrowright') action = 'forward';
    else if (k === 'f12') action = 'devtools';
    if (action) { event.preventDefault(); send('shortcut', action); if (action === 'focusurl') win.webContents.focus(); }
  });
});

app.on('window-all-closed', () => { saveStore(true); stopTor(); app.quit(); });
app.on('before-quit', () => { saveStore(true); stopTor(); });

// ---------- IPC ----------
ipcMain.on('win:minimize', () => win.minimize());
ipcMain.on('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()));
ipcMain.on('win:close', () => win.close());
ipcMain.handle('stats:get', () => store.stats);
ipcMain.handle('tiles:get', () => topSites());

ipcMain.handle('vpn:set', (_e, on, country) => setVpn(on, country));
ipcMain.handle('vpn:get', () => ({ ...vpn, countries: VPN_COUNTRIES }));

ipcMain.handle('account:get', () => accountInfo());
ipcMain.handle('account:register', (_e, n, p) => register(n, p));
ipcMain.handle('account:login', (_e, n, p) => login(n, p));
ipcMain.handle('account:logout', () => logout());

ipcMain.handle('settings:get', () => store.settings);
ipcMain.handle('settings:set', (_e, patch) => {
  store.settings = { ...store.settings, ...(patch || {}) };
  saveStore();
  scheduleSync();
  return store.settings;
});

ipcMain.on('tabs:save', (_e, data) => {
  if (data && Array.isArray(data.urls)) { store.savedTabs = data; saveStore(); scheduleSync(); }
});
ipcMain.handle('tabs:get', () => ({ restore: !!store.settings.restoreTabs, urls: store.savedTabs.urls || [], active: store.savedTabs.active || 0 }));

ipcMain.handle('suggest:get', (_e, q) => suggest(q));

ipcMain.handle('tools:headers', (_e, url) => toolHeaders(url));
ipcMain.handle('tools:cookies', (_e, url) => toolCookies(url));
ipcMain.handle('tools:setUA', (_e, ua) => toolSetUA(ua));
ipcMain.handle('tools:getUA', () => session.fromPartition(PARTITION).getUserAgent());

ipcMain.handle('history:get', (_e, q) => {
  const query = String(q || '').toLowerCase();
  const list = store.history.slice().reverse();
  return (query ? list.filter((h) => h.url.toLowerCase().includes(query) || (h.title || '').toLowerCase().includes(query)) : list).slice(0, 500);
});
ipcMain.handle('history:delete', (_e, ts) => {
  store.history = store.history.filter((h) => h.ts !== ts);
  saveStore();
  return true;
});
ipcMain.handle('history:clear', async (_e, alsoCookies) => {
  store.history = [];
  saveStore(true);
  if (alsoCookies) {
    const ses = session.fromPartition(PARTITION);
    await ses.clearStorageData();
    await ses.clearCache();
  }
  return true;
});

ipcMain.on('open-external', (_e, url) => { if (/^https?:/i.test(url)) shell.openExternal(url); });
