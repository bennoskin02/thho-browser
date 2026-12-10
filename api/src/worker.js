// THHO Konto-Server (Cloudflare Worker)
// Konto zum Anmelden auf mehreren PCs. Speichert Name, Passwort-Hash,
// und synchronisierte Einstellungen/Tabs in Cloudflare KV (THHO_USERS).
// Passwörter werden nie im Klartext gespeichert (PBKDF2-SHA256, 100k Runden).

const enc = new TextEncoder();
const NAME_RE = /^[\p{L}\p{N}._\-]{3,24}$/u;
const SESSION_TTL = 60 * 60 * 24 * 90; // 90 Tage
const MAX_FAILS = 10;
const LOCK_TTL = 900; // 15 Minuten

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET,POST,PUT,OPTIONS',
  'access-control-allow-headers': 'content-type,authorization',
  'access-control-max-age': '86400',
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...CORS },
  });
}
const fail = (msg, status = 400) => json({ error: msg }, status);

function hex(buf) { return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join(''); }
function randHex(n) { return hex(crypto.getRandomValues(new Uint8Array(n))); }

async function hashPw(password, saltHex) {
  const salt = Uint8Array.from(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 100000 }, key, 256);
  return hex(bits);
}
function timingEqual(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

async function readUser(env, lname) {
  const raw = await env.THHO_USERS.get('user:' + lname);
  return raw ? JSON.parse(raw) : null;
}
async function newSession(env, lname) {
  const tok = randHex(32);
  await env.THHO_USERS.put('session:' + tok, lname, { expirationTtl: SESSION_TTL });
  return tok;
}
async function authUser(env, req) {
  const h = req.headers.get('authorization') || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!tok) return null;
  const lname = await env.THHO_USERS.get('session:' + tok);
  if (!lname) return null;
  const user = await readUser(env, lname);
  if (!user) return null;
  return { lname, tok, user };
}
function profile(lname, user) {
  return { name: user.display || lname, created: user.created };
}

async function handle(req, env) {
  const url = new URL(req.url);
  const p = url.pathname.replace(/\/+$/, '') || '/';
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });

  // --- Registrieren ---
  if (p === '/register' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const name = String(body.name || '').trim();
    const password = String(body.password || '');
    const lname = name.toLowerCase();
    if (!NAME_RE.test(name)) return fail('Der Name braucht 3 bis 24 Zeichen (Buchstaben, Zahlen, Punkt, Strich).');
    if (password.length < 6) return fail('Das Passwort braucht mindestens 6 Zeichen.');
    if (password.length > 200) return fail('Das Passwort ist zu lang.');
    if (await env.THHO_USERS.get('user:' + lname)) return fail('Diesen Namen gibt es schon. Melde dich an oder nimm einen anderen.', 409);
    const salt = randHex(16);
    const hash = await hashPw(password, salt);
    const user = { display: name, salt, hash, created: Date.now() };
    await env.THHO_USERS.put('user:' + lname, JSON.stringify(user));
    const tok = await newSession(env, lname);
    return json({ ok: true, token: tok, profile: profile(lname, user) });
  }

  // --- Anmelden ---
  if (p === '/login' && req.method === 'POST') {
    const body = await req.json().catch(() => ({}));
    const lname = String(body.name || '').trim().toLowerCase();
    const password = String(body.password || '');
    if (!lname) return fail('Gib deinen Namen ein.');
    const lockKey = 'lock:' + lname;
    const fails = Number(await env.THHO_USERS.get(lockKey)) || 0;
    if (fails >= MAX_FAILS) return fail('Zu viele Fehlversuche. Warte ein paar Minuten und versuch es nochmal.', 429);
    const user = await readUser(env, lname);
    const bad = !user || !timingEqual(await hashPw(password, user ? user.salt : '0'.repeat(32)), user ? user.hash : '');
    if (bad) {
      await env.THHO_USERS.put(lockKey, String(fails + 1), { expirationTtl: LOCK_TTL });
      return fail('Name oder Passwort stimmt nicht.', 401);
    }
    await env.THHO_USERS.delete(lockKey);
    const tok = await newSession(env, lname);
    return json({ ok: true, token: tok, profile: profile(lname, user) });
  }

  // --- Alles ab hier braucht Anmeldung ---
  const auth = await authUser(env, req);
  if (p === '/me' && req.method === 'GET') {
    if (!auth) return fail('Nicht angemeldet.', 401);
    return json({ ok: true, profile: profile(auth.lname, auth.user) });
  }
  if (p === '/logout' && req.method === 'POST') {
    if (auth) await env.THHO_USERS.delete('session:' + auth.tok);
    return json({ ok: true });
  }
  if (p === '/data' && req.method === 'GET') {
    if (!auth) return fail('Nicht angemeldet.', 401);
    const raw = await env.THHO_USERS.get('data:' + auth.lname);
    return json({ ok: true, data: raw ? JSON.parse(raw) : null });
  }
  if (p === '/data' && req.method === 'PUT') {
    if (!auth) return fail('Nicht angemeldet.', 401);
    const body = await req.json().catch(() => null);
    if (body == null || typeof body !== 'object') return fail('Ungültige Daten.');
    const str = JSON.stringify(body);
    if (str.length > 200000) return fail('Zu viele Daten.');
    await env.THHO_USERS.put('data:' + auth.lname, str);
    return json({ ok: true });
  }

  return fail('Nicht gefunden.', 404);
}

export default {
  async fetch(req, env) {
    try {
      return await handle(req, env);
    } catch (e) {
      return fail('Serverfehler: ' + e.message, 500);
    }
  },
};
