const $ = (id) => document.getElementById(id);
const T = window.thho;
const NEWTAB = T.newTabUrl();
const SEARCH = 'https://duckduckgo.com/?q=';

const tabsEl = $('tabs');
const viewsEl = $('views');
const urlInput = $('url');

let tabs = [];          // { id, el, view, blocked, wcId }
let activeId = null;
let nextId = 1;
let totalStats = { trackers: 0, ads: 0 };
let vpnState = { on: false };
let vpnBusy = false;
let account = null;
let settings = { restoreTabs: true, suggestions: true };
let restoring = false;

const SHIELD = '<svg class="favicon" viewBox="0 0 24 24"><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"/></svg>';
const CLOSE = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';

// ---------- Hilfsfunktionen ----------
function toUrl(text) {
  const t = text.trim();
  if (!t) return NEWTAB;
  if (/^(https?|file):\/\//i.test(t)) return t;
  if (/^localhost(:\d+)?(\/.*)?$/i.test(t)) return 'http://' + t;
  if (!/\s/.test(t) && /^[^\s]+\.[a-z]{2,}(:\d+)?(\/.*)?$/i.test(t)) return 'https://' + t;
  return SEARCH + encodeURIComponent(t);
}
function isNewTab(url) { return !url || url.startsWith(NEWTAB.split('?')[0]); }
function displayUrl(url) { return isNewTab(url) ? '' : url; }
function current() { return tabs.find((t) => t.id === activeId); }
function htmlToEl(html) { const d = document.createElement('div'); d.innerHTML = html; return d.firstChild; }
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

let toastTimer;
function toast(msg, ms = 3500) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- Tabs ----------
function createTab(url = NEWTAB, activate = true) {
  const id = nextId++;
  const tabEl = el('div', 'tab');
  tabEl.innerHTML = `${SHIELD}<span class="title">Neuer Tab</span><button class="close" title="Tab schließen">${CLOSE}</button>`;
  tabsEl.appendChild(tabEl);

  const view = document.createElement('webview');
  view.setAttribute('partition', 'persist:thho');
  view.setAttribute('allowpopups', '');
  view.setAttribute('src', url);
  viewsEl.appendChild(view);

  const tab = { id, el: tabEl, view, blocked: 0, wcId: null };
  tabs.push(tab);

  tabEl.addEventListener('mousedown', (e) => {
    if (e.button === 1) { e.preventDefault(); closeTab(id); }
    else if (!e.target.closest('.close')) activateTab(id);
  });
  tabEl.querySelector('.close').addEventListener('click', (e) => { e.stopPropagation(); closeTab(id); });

  wireView(tab);
  if (activate) activateTab(id);
  persistTabs();
  return tab;
}

function setFavicon(tab, src) {
  const old = tab.el.querySelector('.favicon, img');
  if (src) {
    const img = document.createElement('img');
    img.src = src;
    img.onerror = () => img.replaceWith(htmlToEl(SHIELD));
    old.replaceWith(img);
  } else if (old.tagName === 'IMG') {
    old.replaceWith(htmlToEl(SHIELD));
  }
}

async function fillNewTab(view) {
  const tiles = await T.getTiles();
  const data = { stats: totalStats, vpn: vpnState.on ? (vpnState.countryName || 'An') : null, tiles };
  view.executeJavaScript(`window.setData && window.setData(${JSON.stringify(data)})`).catch(() => {});
}

function wireView(tab) {
  const { view } = tab;
  const title = tab.el.querySelector('.title');

  view.addEventListener('dom-ready', () => {
    tab.wcId = view.getWebContentsId();
    if (isNewTab(view.getURL())) fillNewTab(view);
  });
  view.addEventListener('page-title-updated', (e) => {
    title.textContent = isNewTab(view.getURL()) ? 'Neuer Tab' : e.title;
    title.title = e.title;
  });
  view.addEventListener('page-favicon-updated', (e) => setFavicon(tab, e.favicons && e.favicons[0]));
  view.addEventListener('did-start-loading', () => {
    tab.el.classList.add('loading');
    if (tab.id === activeId) progress(true);
  });
  view.addEventListener('did-stop-loading', () => {
    tab.el.classList.remove('loading');
    if (tab.id === activeId) { progress(false); updateNav(); }
    persistTabs();
  });
  view.addEventListener('did-navigate', (e) => {
    tab.blocked = 0;
    if (isNewTab(e.url)) setFavicon(tab, null);
    if (tab.id === activeId) { updateNav(); updateShield(); }
  });
  view.addEventListener('did-navigate-in-page', () => { if (tab.id === activeId) updateNav(); });
  view.addEventListener('did-fail-load', (e) => {
    if (e.errorCode === -3 || !e.isMainFrame) return; // -3 = abgebrochen
    const msg = vpnState.on
      ? 'Seite nicht erreichbar. Über den VPN dauert es manchmal länger. Neu laden oder VPN kurz aus.'
      : `Seite nicht erreichbar (${e.errorDescription}).`;
    if (tab.id === activeId) toast(msg, 5000);
  });
}

function activateTab(id) {
  activeId = id;
  for (const t of tabs) {
    const on = t.id === id;
    t.el.classList.toggle('active', on);
    t.view.classList.toggle('active', on);
  }
  updateNav();
  updateShield();
  persistTabs();
  const t = current();
  if (t && isNewTab(safeUrl(t.view))) setTimeout(() => urlInput.focus(), 50);
}

function closeTab(id) {
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const [t] = tabs.splice(idx, 1);
  t.el.remove();
  t.view.remove();
  if (!tabs.length) { T.close(); return; }
  if (activeId === id) activateTab(tabs[Math.min(idx, tabs.length - 1)].id);
  persistTabs();
}

function safeUrl(view) { try { return view.getURL(); } catch { return view.getAttribute('src'); } }

// ---------- Offene Tabs merken ----------
let saveTabsTimer;
function persistTabs() {
  if (restoring) return;
  clearTimeout(saveTabsTimer);
  saveTabsTimer = setTimeout(() => {
    const urls = tabs.map((t) => { const u = safeUrl(t.view); return isNewTab(u) ? '' : u; });
    const active = Math.max(0, tabs.findIndex((t) => t.id === activeId));
    T.tabs.save({ urls, active });
  }, 400);
}

// ---------- Navigation ----------
function updateNav() {
  const t = current();
  if (!t) return;
  let back = false, fwd = false, url = t.view.getAttribute('src');
  try { back = t.view.canGoBack(); fwd = t.view.canGoForward(); url = t.view.getURL(); } catch {}
  $('btn-back').disabled = !back;
  $('btn-fwd').disabled = !fwd;
  if (document.activeElement !== urlInput) urlInput.value = displayUrl(url);
  const secure = /^https:/i.test(url);
  $('lock').classList.toggle('secure', secure);
  $('lock').title = secure ? 'Sichere Verbindung (HTTPS)' : 'Keine verschlüsselte Verbindung';
}

let progTimer;
function progress(on) {
  const p = $('progress');
  clearInterval(progTimer);
  if (on) {
    let w = 10; p.style.width = w + '%'; p.classList.add('active');
    progTimer = setInterval(() => { w = Math.min(90, w + (90 - w) * 0.1); p.style.width = w + '%'; }, 200);
  } else {
    p.style.width = '100%';
    setTimeout(() => { p.classList.remove('active'); p.style.width = '0'; }, 300);
  }
}

function navigate(text) {
  const t = current();
  if (!t) return;
  t.view.loadURL(toUrl(text));
  t.view.focus();
}

$('urlform').addEventListener('submit', (e) => { e.preventDefault(); navigate(urlInput.value); });
urlInput.addEventListener('focus', () => setTimeout(() => urlInput.select(), 0));
urlInput.addEventListener('keydown', (e) => { if (e.key === 'Escape') { updateNav(); urlInput.blur(); } });
$('btn-back').onclick = () => current()?.view.goBack();
$('btn-fwd').onclick = () => current()?.view.goForward();
$('btn-reload').onclick = () => current()?.view.reload();
$('btn-home').onclick = () => current()?.view.loadURL(NEWTAB);
$('btn-newtab').onclick = () => createTab();

// ---------- Fenster ----------
$('btn-close').onclick = () => T.close();
$('btn-min').onclick = () => T.minimize();
$('btn-max').onclick = () => T.maximize();
document.querySelector('.drag-space').addEventListener('dblclick', () => T.maximize());
T.on('maximized', (m) => document.body.classList.toggle('maximized', m));

// ---------- Popups ----------
function closePops() { document.querySelectorAll('.pop').forEach((p) => p.classList.add('hidden')); }
function togglePop(id) {
  const p = $(id);
  const wasHidden = p.classList.contains('hidden');
  closePops();
  if (wasHidden) p.classList.remove('hidden');
  return wasHidden;
}
document.addEventListener('click', (e) => { if (!e.target.closest('.pop, #btn-vpn, #btn-menu')) closePops(); });

// ---------- Blocker-Anzeige ----------
function updateShield() {
  const t = current();
  $('shield-label').textContent = `${t ? t.blocked : 0} blockiert`;
}
T.on('stats', (s, wcId) => {
  totalStats = s;
  const t = tabs.find((x) => x.wcId === wcId);
  if (t) { t.blocked++; if (t.id === activeId) updateShield(); }
});
T.on('blocker-status', (ok) => { if (!ok) toast('Der Werbeblocker konnte seine Listen nicht laden. Prüfe dein Internet.'); });
$('btn-shield').onclick = () => {
  toast(`Insgesamt blockiert: ${totalStats.trackers.toLocaleString('de-DE')} Tracker und ${totalStats.ads.toLocaleString('de-DE')} Werbeanfragen. Ganze Seiten werden nie gesperrt.`);
};
T.getStats().then((s) => { totalStats = s; });

// ---------- VPN ----------
let vpnCountries = {};
function setVpnPill(state, text) {
  const b = $('btn-vpn');
  b.classList.toggle('on', state === 'on');
  b.classList.toggle('busy', state === 'busy');
  $('vpn-label').textContent = text;
}
async function renderVpnPop() {
  const info = await T.getVpn();
  vpnCountries = info.countries;
  const sel = $('vpn-country');
  const prev = sel.value || 'random';
  sel.innerHTML = '';
  sel.appendChild(new Option('Zufällig', 'random'));
  for (const [code, name] of Object.entries(vpnCountries)) {
    sel.appendChild(new Option(name, code));
  }
  sel.value = prev;
  $('vpn-toggle').textContent = vpnState.on ? 'Trennen' : 'Verbinden';
  $('vpn-toggle').className = 'btn wide ' + (vpnState.on ? 'danger' : 'primary');
}
$('btn-vpn').onclick = async () => { if (togglePop('vpn-pop')) await renderVpnPop(); };
$('vpn-country').onchange = () => { if (vpnState.on) connectVpn(true); };
$('vpn-toggle').onclick = () => connectVpn(!vpnState.on);

async function connectVpn(on) {
  if (vpnBusy) return;
  vpnBusy = true;
  closePops();
  setVpnPill('busy', on ? 'Verbinde…' : 'Trenne…');
  const res = await T.setVpn(on, $('vpn-country').value || 'random');
  vpnBusy = false;
  vpnState = res;
  setVpnPill(res.on ? 'on' : 'off', res.on ? `VPN · ${res.country.toUpperCase()}` : 'VPN aus');
  if (res.error) toast(res.error, 6000);
  else toast(res.on ? `VPN an: Du erscheinst jetzt in ${res.countryName}.` : 'VPN aus: Direkte Verbindung.');
  current()?.view.reload();
}
T.on('vpn-progress', (p) => { if (vpnBusy) setVpnPill('busy', `Verbinde ${p}%`); });

// ---------- Modals ----------
function openModal(id) {
  $('modal-bg').classList.remove('hidden');
  document.querySelectorAll('.modal').forEach((m) => m.classList.toggle('hidden', m.id !== id));
}
function closeModal() { $('modal-bg').classList.add('hidden'); }
$('modal-bg').addEventListener('mousedown', (e) => { if (e.target.id === 'modal-bg') closeModal(); });
document.querySelectorAll('.modal-x').forEach((b) => { b.onclick = closeModal; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeModal(); closePops(); } });

// ---------- Konto ----------
let accMode = 'login';
function setAccMode(mode) {
  accMode = mode;
  $('acc-tab-login').classList.toggle('on', mode === 'login');
  $('acc-tab-reg').classList.toggle('on', mode === 'register');
  $('acc-submit').textContent = mode === 'login' ? 'Anmelden' : 'Konto erstellen';
  $('acc-pass').autocomplete = mode === 'login' ? 'current-password' : 'new-password';
  $('acc-error').classList.add('hidden');
}
$('acc-tab-login').onclick = () => setAccMode('login');
$('acc-tab-reg').onclick = () => setAccMode('register');

function renderAccount(info) {
  account = info;
  $('acc-out').classList.toggle('hidden', info.loggedIn);
  $('acc-in').classList.toggle('hidden', !info.loggedIn);
  $('btn-account').title = info.loggedIn ? `Konto: ${info.name}` : 'Konto (optional)';
  $('btn-account').classList.toggle('on-acc', info.loggedIn);
  if (info.loggedIn) {
    $('acc-display').textContent = info.name;
    $('acc-avatar').textContent = info.name.charAt(0).toUpperCase();
    $('acc-since').textContent = info.created ? `Dabei seit ${new Date(info.created).toLocaleDateString('de-DE')}` : '';
    $('acc-dl').textContent = String(info.downloads);
  }
}
async function openAccount() {
  renderAccount(await T.account.get());
  openModal('modal-account');
  if (!account.loggedIn) setTimeout(() => $('acc-name').focus(), 50);
}
$('btn-account').onclick = () => openAccount();
$('acc-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('acc-name').value, pass = $('acc-pass').value;
  const res = accMode === 'login' ? await T.account.login(name, pass) : await T.account.register(name, pass);
  if (res.error) { $('acc-error').textContent = res.error; $('acc-error').classList.remove('hidden'); return; }
  $('acc-pass').value = '';
  renderAccount(res.info);
  if (res.settings) applySettings(res.settings);
  closeModal();
  toast(accMode === 'login'
    ? `Willkommen zurück, ${res.info.name}! Deine Einstellungen und Tabs sind dabei.`
    : `Konto erstellt. Willkommen, ${res.info.name}!`);
});
$('acc-logout').onclick = async () => { renderAccount(await T.account.logout()); toast('Abgemeldet.'); };
T.account.get().then(renderAccount);
T.on('account', renderAccount);

// ---------- Einstellungen ----------
function applySettings(s) {
  settings = { ...settings, ...s };
  if ($('set-restore')) $('set-restore').checked = !!settings.restoreTabs;
  if ($('set-suggest')) $('set-suggest').checked = !!settings.suggestions;
  if (!settings.suggestions) hideSuggest();
}
T.on('settings', applySettings);
function openSettings() {
  $('set-restore').checked = !!settings.restoreTabs;
  $('set-suggest').checked = !!settings.suggestions;
  openModal('modal-settings');
}
async function toggleSetting(key, on) {
  settings[key] = on;
  const s = await T.settings.set({ [key]: on });
  applySettings(s);
}
$('set-restore').addEventListener('change', (e) => toggleSetting('restoreTabs', e.target.checked));
$('set-suggest').addEventListener('change', (e) => toggleSetting('suggestions', e.target.checked));

// ---------- Suchvorschläge ---------
const sugBox = $('suggest');
let sugItems = [];
let sugIndex = -1;
let sugSeq = 0;
const SUG_GLOBE = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>';
const SUG_SEARCH = '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
const SUG_CLOCK = '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>';

function hideSuggest() { sugBox.classList.add('hidden'); sugBox.innerHTML = ''; sugItems = []; sugIndex = -1; }
function looksLikeUrl(t) { return /^(https?|file):\/\//i.test(t) || /^localhost(:\d+)?/i.test(t) || (!/\s/.test(t) && /^[^\s]+\.[a-z]{2,}/i.test(t)); }

function renderSuggest(q, phrases, histItems) {
  sugItems = [];
  if (looksLikeUrl(q)) sugItems.push({ type: 'url', text: q });
  for (const h of histItems) sugItems.push({ type: 'hist', text: h.url, label: h.title });
  for (const p of phrases) { if (p.toLowerCase() !== q.toLowerCase() && !sugItems.some((s) => s.text === p)) sugItems.push({ type: 'search', text: p }); }
  sugItems = sugItems.slice(0, 8);
  if (!sugItems.length) { hideSuggest(); return; }
  sugBox.innerHTML = '';
  sugItems.forEach((it, i) => {
    const row = el('div', 'sug');
    row.innerHTML = it.type === 'search' ? SUG_SEARCH : it.type === 'hist' ? SUG_CLOCK : SUG_GLOBE;
    const q2 = el('span', 'q', it.type === 'hist' ? (it.label || it.text) : it.text);
    row.appendChild(q2);
    row.appendChild(el('span', 'tag', it.type === 'url' ? 'Öffnen' : it.type === 'hist' ? 'Verlauf' : 'Suchen'));
    row.addEventListener('mousedown', (e) => { e.preventDefault(); chooseSuggest(i); });
    row.addEventListener('mouseenter', () => setSugIndex(i));
    sugBox.appendChild(row);
  });
  sugIndex = -1;
  sugBox.classList.remove('hidden');
}
function setSugIndex(i) {
  sugIndex = i;
  [...sugBox.children].forEach((c, n) => c.classList.toggle('sel', n === i));
}
function chooseSuggest(i) {
  const it = sugItems[i]; if (!it) return;
  hideSuggest();
  urlInput.blur();
  navigate(it.type === 'hist' || it.type === 'url' ? it.text : it.text);
}

let sugTimer;
urlInput.addEventListener('input', () => {
  const q = urlInput.value.trim();
  if (!settings.suggestions || !q) { hideSuggest(); return; }
  clearTimeout(sugTimer);
  const seq = ++sugSeq;
  sugTimer = setTimeout(async () => {
    const histAll = await T.history.get(q);
    const seen = new Set();
    const hist = histAll.filter((h) => { const k = h.url; if (seen.has(k)) return false; seen.add(k); return true; }).slice(0, 2);
    const phrases = await T.suggest(q);
    if (seq !== sugSeq || document.activeElement !== urlInput) return;
    renderSuggest(q, phrases, hist);
  }, 140);
});
urlInput.addEventListener('blur', () => setTimeout(hideSuggest, 120));
urlInput.addEventListener('keydown', (e) => {
  if (sugBox.classList.contains('hidden')) return;
  if (e.key === 'ArrowDown') { e.preventDefault(); setSugIndex((sugIndex + 1) % sugItems.length); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); setSugIndex((sugIndex - 1 + sugItems.length) % sugItems.length); }
  else if (e.key === 'Enter' && sugIndex >= 0) { e.preventDefault(); chooseSuggest(sugIndex); }
  else if (e.key === 'Escape') { hideSuggest(); }
});

// ---------- Werkzeuge (legale Browser-Tools) ----------
const td = () => $('tool-body');
function toolInput(ph) { const t = el('textarea'); t.placeholder = ph; t.spellcheck = false; return t; }
function toolOut() { const t = el('textarea'); t.className = 'out'; t.readOnly = true; return t; }
function btn(label, cls, fn) { const b = el('button', 'btn ' + (cls || ''), label); b.type = 'button'; b.onclick = fn; return b; }
async function pageUrl() { const u = safeUrl(current()?.view || {}); return isNewTab(u) ? '' : u; }

async function sha(algo, text) {
  const buf = await crypto.subtle.digest(algo, new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function b64urlDecode(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/'); while (s.length % 4) s += '=';
  return decodeURIComponent(escape(atob(s)));
}

const TOOLS = {
  base64() {
    const inp = toolInput('Text hier eingeben…'); const out = toolOut();
    const run = (dec) => { try { out.value = dec ? decodeURIComponent(escape(atob(inp.value.trim()))) : btoa(unescape(encodeURIComponent(inp.value))); } catch { out.value = '(ungültige Eingabe)'; } };
    td().append(inp, rowOf(btn('Kodieren', 'primary', () => run(false)), btn('Dekodieren', '', () => run(true)), copyBtn(out)), out);
  },
  url() {
    const inp = toolInput('Text oder URL…'); const out = toolOut();
    td().append(inp, rowOf(btn('Kodieren', 'primary', () => { out.value = encodeURIComponent(inp.value); }), btn('Dekodieren', '', () => { try { out.value = decodeURIComponent(inp.value); } catch { out.value = '(ungültig)'; } }), copyBtn(out)), out);
  },
  hash() {
    const inp = toolInput('Text zum Hashen…'); const out = toolOut();
    const run = async (a) => { out.value = inp.value ? await sha(a, inp.value) : ''; };
    td().append(inp, rowOf(btn('SHA-256', 'primary', () => run('SHA-256')), btn('SHA-1', '', () => run('SHA-1')), btn('SHA-512', '', () => run('SHA-512')), copyBtn(out)), out);
  },
  jwt() {
    const inp = toolInput('JWT-Token (xxx.yyy.zzz)…'); const out = toolOut(); out.style.minHeight = '140px';
    const run = () => {
      const parts = inp.value.trim().split('.');
      if (parts.length < 2) { out.value = '(kein gültiges JWT)'; return; }
      try {
        const head = JSON.parse(b64urlDecode(parts[0]));
        const payload = JSON.parse(b64urlDecode(parts[1]));
        out.value = 'HEADER:\n' + JSON.stringify(head, null, 2) + '\n\nPAYLOAD:\n' + JSON.stringify(payload, null, 2);
      } catch { out.value = '(konnte das Token nicht lesen)'; }
    };
    td().append(inp, rowOf(btn('Dekodieren', 'primary', run), copyBtn(out)), el('p', 'tool-note', 'Zeigt nur den Inhalt an. Die Signatur wird nicht geprüft oder verändert.'), out);
  },
  async headers() {
    const url = await pageUrl();
    td().append(el('p', 'tool-note', url ? 'Antwort-Header von: ' + url : 'Im aktuellen Tab ist keine Webseite offen.'));
    if (!url) return;
    const res = await T.tools.headers(url);
    if (res.error) { td().append(el('p', 'tool-note', res.error)); return; }
    const tbl = el('table', 'kv');
    tbl.appendChild(kvRow('Status', String(res.status)));
    for (const [k, v] of Object.entries(res.headers)) tbl.appendChild(kvRow(k, v));
    td().appendChild(tbl);
  },
  async cookies() {
    const url = await pageUrl();
    td().append(el('p', 'tool-note', url ? 'Cookies von: ' + url : 'Im aktuellen Tab ist keine Webseite offen.'));
    if (!url) return;
    const cs = await T.tools.cookies(url);
    if (!cs.length) { td().append(el('p', 'tool-note', 'Keine Cookies für diese Seite.')); return; }
    const tbl = el('table', 'kv');
    for (const c of cs) tbl.appendChild(kvRow(c.name, c.value + (c.httpOnly ? '  · httpOnly' : '') + (c.secure ? ' · secure' : '')));
    td().appendChild(tbl);
  },
  async source() {
    const v = current()?.view; const url = await pageUrl();
    const out = toolOut(); out.style.minHeight = '320px';
    td().append(el('p', 'tool-note', url ? 'Quelltext von: ' + url : 'Im aktuellen Tab ist keine Webseite offen.'), rowOf(copyBtn(out)), out);
    if (!url) return;
    try { out.value = await v.executeJavaScript('document.documentElement.outerHTML'); } catch { out.value = '(Quelltext nicht verfügbar)'; }
  },
  async ua() {
    const cur = await T.tools.getUA();
    const inp = toolInput(''); inp.value = cur; inp.style.minHeight = '60px';
    td().append(el('p', 'tool-note', 'User-Agent dieser Browser-Sitzung. Ändern kann helfen, wenn eine Seite den Browser nicht erkennt.'), inp,
      rowOf(
        btn('Übernehmen', 'primary', async () => { const ua = await T.tools.setUA(inp.value); inp.value = ua; toast('User-Agent gesetzt. Lade die Seite neu.'); }),
        btn('Zurücksetzen', '', async () => { const ua = await T.tools.setUA(''); inp.value = ua; toast('Auf Standard zurückgesetzt.'); }),
      ));
  },
};
function rowOf(...els) { const r = el('div', 'tool-row'); els.forEach((e) => e && r.appendChild(e)); return r; }
function copyBtn(out) { return btn('Kopieren', '', () => { if (out.value) { navigator.clipboard.writeText(out.value); toast('Kopiert.'); } }); }
function kvRow(k, v) { const tr = el('tr'); tr.appendChild(el('td', null, k)); tr.appendChild(el('td', null, v)); return tr; }
function showTool(name) {
  [...$('tool-tabs').children].forEach((b) => b.classList.toggle('on', b.dataset.tool === name));
  td().innerHTML = '';
  TOOLS[name]();
}
$('tool-tabs').addEventListener('click', (e) => { const n = e.target.closest('button')?.dataset.tool; if (n) showTool(n); });
function openTools() { openModal('modal-tools'); showTool('base64'); }

// ---------- Verlauf ----------
function dayLabel(ts) {
  const d = new Date(ts), today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return 'Heute';
  if (d.toDateString() === y.toDateString()) return 'Gestern';
  return d.toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
}
async function renderHistory() {
  const list = await T.history.get($('hist-search').value);
  const box = $('hist-list');
  box.innerHTML = '';
  if (!list.length) { box.appendChild(el('div', 'empty', $('hist-search').value ? 'Nichts gefunden.' : 'Dein Verlauf ist leer.')); return; }
  let lastDay = '';
  for (const h of list) {
    const day = dayLabel(h.ts);
    if (day !== lastDay) { box.appendChild(el('div', 'hist-day', day)); lastDay = day; }
    const row = el('div', 'hist-item');
    row.appendChild(el('span', 't', new Date(h.ts).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })));
    row.appendChild(el('span', 'ti', h.title || h.url));
    let host = ''; try { host = new URL(h.url).hostname; } catch {}
    row.appendChild(el('span', 'h', host));
    const del = el('button', 'icon-btn del');
    del.title = 'Aus dem Verlauf löschen';
    del.innerHTML = CLOSE;
    del.onclick = async (e) => { e.stopPropagation(); await T.history.remove(h.ts); renderHistory(); };
    row.appendChild(del);
    row.onclick = () => { closeModal(); current()?.view.loadURL(h.url); };
    box.appendChild(row);
  }
}
function openHistory() { openModal('modal-history'); $('hist-search').value = ''; renderHistory(); }
$('btn-history').onclick = openHistory;
$('hist-search').addEventListener('input', renderHistory);
$('hist-clear').onclick = async () => {
  const cookies = $('hist-cookies').checked;
  await T.history.clear(cookies);
  renderHistory();
  toast(cookies ? 'Verlauf, Cookies und Cache gelöscht.' : 'Verlauf gelöscht.');
  for (const t of tabs) if (isNewTab(safeUrl(t.view))) fillNewTab(t.view);
};

// ---------- Menü ----------
$('btn-menu').onclick = (e) => { e.stopPropagation(); togglePop('menu'); };
$('menu').addEventListener('click', (e) => {
  const a = e.target.closest('button')?.dataset.action;
  const v = current()?.view;
  closePops();
  if (a === 'newtab') createTab();
  if (a === 'history') openHistory();
  if (a === 'account') openAccount();
  if (a === 'settings') openSettings();
  if (a === 'tools') openTools();
  if (a === 'zoomin') v?.setZoomLevel(v.getZoomLevel() + 0.5);
  if (a === 'zoomout') v?.setZoomLevel(v.getZoomLevel() - 0.5);
  if (a === 'zoomreset') v?.setZoomLevel(0);
  if (a === 'devtools') v?.openDevTools();
});

// ---------- Tastenkürzel ----------
function shortcut(key) {
  const v = current()?.view;
  switch (key) {
    case 'newtab': createTab(); break;
    case 'closetab': closeTab(activeId); break;
    case 'focusurl': urlInput.focus(); break;
    case 'history': openHistory(); break;
    case 'reload': v?.reload(); break;
    case 'back': v?.goBack(); break;
    case 'forward': v?.goForward(); break;
    case 'devtools': v?.openDevTools(); break;
    case 'nexttab': {
      const i = tabs.findIndex((t) => t.id === activeId);
      activateTab(tabs[(i + 1) % tabs.length].id); break;
    }
  }
}
T.on('shortcut', shortcut);
document.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (e.target.closest && e.target.closest('.modal input')) {
    if (!(e.ctrlKey && ['t', 'w', 'tab'].includes(k))) return;
  }
  if (e.ctrlKey && k === 't') shortcut('newtab');
  else if (e.ctrlKey && k === 'w') shortcut('closetab');
  else if (e.ctrlKey && k === 'l') shortcut('focusurl');
  else if (e.ctrlKey && k === 'h') shortcut('history');
  else if (e.ctrlKey && k === 'tab') shortcut('nexttab');
  else if (k === 'f5' || (e.ctrlKey && k === 'r')) shortcut('reload');
  else if (e.altKey && k === 'arrowleft') shortcut('back');
  else if (e.altKey && k === 'arrowright') shortcut('forward');
  else if (k === 'f12') shortcut('devtools');
  else return;
  e.preventDefault();
});

T.on('open-tab', (url) => createTab(url));
T.on('download', (name, state, info) => {
  if (info) renderAccount(info);
  if (state !== 'completed') { toast(`Download fehlgeschlagen: ${name}`); return; }
  toast(`Download fertig: ${name} (Ordner Downloads)`, 5000);
});

// ---------- Start: Einstellungen laden und Tabs wiederherstellen ----------
async function init() {
  try { settings = await T.settings.get(); } catch {}
  let opened = false;
  try {
    const saved = await T.tabs.get();
    if (saved.restore && saved.urls && saved.urls.length) {
      restoring = true;
      saved.urls.forEach((u, i) => createTab(u || undefined, false));
      const act = tabs[Math.min(saved.active || 0, tabs.length - 1)];
      if (act) activateTab(act.id);
      restoring = false;
      opened = tabs.length > 0;
    }
  } catch {}
  if (!opened) createTab();
  persistTabs();
}
init();
