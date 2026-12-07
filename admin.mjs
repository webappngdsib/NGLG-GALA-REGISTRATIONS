import catalog from './public/catalog.json' with { type: 'json' };
import { confirmation } from './reports.mjs';
import { validate } from './validate.mjs';
import { gmailConfigured, sendGmail } from './gmail.mjs';

// Private management page for registrations. Access uses the same secret as
// /export (EXPORT_ACCESS_KEY). After sign-in a signed, HttpOnly cookie keeps
// the session for a few hours, so the key never appears in a URL.

const COOKIE = '__Host-nglg_admin';
const SESSION_SECONDS = 8 * 60 * 60;
const ASSEMBLIES = ['dec2026', 'may2027'];
const encoder = new TextEncoder();

const securityHeaders = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY'
};

const json = (status, value, headers = {}) => Response.json(value, { status, headers: { ...securityHeaders, ...headers } });

function keyConfigured(env) {
  return typeof env.EXPORT_ACCESS_KEY === 'string' && env.EXPORT_ACCESS_KEY.length >= 24;
}

async function hmac(env, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode('nglg-admin:' + env.EXPORT_ACCESS_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

function sameBytes(a, b) {
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

async function keyMatches(env, key) {
  if (typeof key !== 'string' || !key || key.length > 256) return false;
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(key)),
    crypto.subtle.digest('SHA-256', encoder.encode(env.EXPORT_ACCESS_KEY))
  ]);
  return sameBytes(actual, expected);
}

async function createSession(env) {
  const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
  return expires + '.' + hex(await hmac(env, 'session:' + expires));
}

async function validSession(request, env) {
  if (!keyConfigured(env)) return false;
  const cookie = (request.headers.get('Cookie') || '').split(/;\s*/)
    .find(part => part.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(cookie || '');
  if (!match || Number(match[1]) <= Date.now() / 1000) return false;
  const expected = await hmac(env, 'session:' + match[1]);
  const actual = Uint8Array.from(match[2].match(/../g), byte => parseInt(byte, 16));
  return sameBytes(actual, expected);
}

const sessionCookie = (value, maxAge) =>
  `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;

function nonce() {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

function html(status, body, scriptNonce, extraHeaders = {}) {
  return new Response(body, {
    status,
    headers: {
      ...securityHeaders,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; " +
        "connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" +
        (scriptNonce ? `; script-src 'nonce-${scriptNonce}'` : ''),
      ...extraHeaders
    }
  });
}

const escapeHtml = value => String(value).replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

function loginPage(status, message = '') {
  return html(status, `<!doctype html><html lang="el"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Διαχείριση εγγραφών</title>
<style>body{font:1rem system-ui,sans-serif;background:#f1f4f9;color:#102d52;margin:0;padding:1rem}
main{max-width:28rem;margin:8vh auto;background:#fff;padding:1.5rem;border-radius:.75rem;box-shadow:0 2px 12px #102d5222}
h1{font-size:1.4rem;margin-top:0}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.7rem;margin-top:.5rem}
input{border:1px solid #9fb0c8;border-radius:.3rem}button{color:#fff;background:#123f78;border:0;border-radius:.3rem;cursor:pointer;margin-top:1rem}
p[role]{color:#942b1f;font-weight:600}</style>
<main><h1>Διαχείριση εγγραφών δείπνου</h1>
${message ? '<p role="alert">' + escapeHtml(message) + '</p>' : ''}
<form method="post" action="/admin/login"><label for="key">Κλειδί πρόσβασης</label>
<input id="key" name="key" type="password" autocomplete="current-password" required maxlength="256" autofocus>
<button>Είσοδος</button></form></main></html>`);
}

async function readKey(request) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '') ||
      Number(request.headers.get('Content-Length')) > 4000) return null;
  return (await request.formData()).get('key');
}

async function readJson(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) throw new Error('Μη έγκυρη υποβολή.');
  const text = await request.text();
  if (text.length > 12000) throw new Error('Υπερβολικά μεγάλη δήλωση.');
  const body = JSON.parse(text);
  if (!body || typeof body !== 'object' || !body.data || typeof body.data !== 'object') throw new Error('Μη έγκυρη δήλωση.');
  return body;
}

function rowView(row) {
  let data = {};
  try { data = JSON.parse(row.payload); } catch { /* keep the raw row visible */ }
  return { ...data, id: row.id, assembly: row.assembly, mobile: row.mobile, created: row.created };
}

async function sendConfirmation(env, data, updated) {
  if (!gmailConfigured(env)) return false;
  try {
    return await sendGmail(env, confirmation(data, { updated }));
  } catch {
    console.error('Admin confirmation Gmail delivery failed');
    return false;
  }
}

const isUniqueError = error => /UNIQUE/i.test(String(error?.message || error));
const duplicate = () => json(409, { error: 'Υπάρχει ήδη εγγραφή με αυτό το κινητό στην ίδια Συνέλευση.' });

async function api(request, env, path) {
  // A custom header cannot be sent cross-site without a CORS preflight, which
  // this Worker never approves for /admin. Together with the SameSite cookie
  // this blocks cross-site requests that try to reuse the session.
  if (request.headers.get('X-NGLG-Admin') !== '1') return json(403, { error: 'Μη επιτρεπτό αίτημα.' });
  if (!await validSession(request, env)) return json(401, { error: 'Η σύνδεση έληξε. Συνδεθείτε ξανά.' });

  if (path === '/admin/api/registrations' && request.method === 'GET') {
    const rows = [];
    let lastId = 0;
    for (;;) {
      const { results } = await env.DB.prepare(
        "SELECT id, assembly, mobile, created, payload FROM registrations WHERE id > ? AND assembly IN ('dec2026', 'may2027') ORDER BY id LIMIT 500"
      ).bind(lastId).all();
      rows.push(...results.map(rowView));
      if (results.length < 500) break;
      lastId = results.at(-1).id;
    }
    return json(200, { rows, emailReady: gmailConfigured(env), now: new Date().toISOString() });
  }

  if (path === '/admin/api/registrations' && request.method === 'POST') {
    let body, data;
    try {
      body = await readJson(request);
      data = validate(body.data);
    } catch (error) {
      return json(400, { error: error instanceof SyntaxError ? 'Μη έγκυρη δήλωση.' : error.message });
    }
    const now = new Date().toISOString();
    let row;
    try {
      row = await env.DB.prepare(`
        INSERT INTO registrations (assembly, mobile, created, payload) VALUES (?, ?, ?, ?)
        ON CONFLICT (assembly, mobile) DO NOTHING RETURNING id
      `).bind(data.assembly, data.mobile, now, JSON.stringify({ ...data, source: 'admin' })).first();
    } catch {
      console.error('Admin D1 insert failed');
      return json(503, { error: 'Η καταχώριση απέτυχε. Δοκιμάστε ξανά.' });
    }
    if (!row) return duplicate();
    const emailSent = body.sendEmail === true ? await sendConfirmation(env, data, false) : false;
    return json(201, { id: row.id, emailSent });
  }

  const match = /^\/admin\/api\/registrations\/(\d{1,12})$/.exec(path);
  if (!match) return json(404, { error: 'Δεν βρέθηκε.' });
  const id = Number(match[1]);
  const existing = await env.DB.prepare(
    "SELECT id, payload FROM registrations WHERE id = ? AND assembly IN ('dec2026', 'may2027')"
  ).bind(id).first();
  if (!existing) return json(404, { error: 'Η εγγραφή δεν υπάρχει πλέον. Ανανεώστε τη λίστα.' });

  if (request.method === 'PUT') {
    let body, data;
    try {
      body = await readJson(request);
      data = validate(body.data);
    } catch (error) {
      return json(400, { error: error instanceof SyntaxError ? 'Μη έγκυρη δήλωση.' : error.message });
    }
    let previous = {};
    try { previous = JSON.parse(existing.payload); } catch { /* replaced below */ }
    const payload = { ...data, ...(previous.source ? { source: previous.source } : {}), updatedAt: new Date().toISOString() };
    try {
      await env.DB.prepare('UPDATE registrations SET assembly = ?, mobile = ?, payload = ? WHERE id = ?')
        .bind(data.assembly, data.mobile, JSON.stringify(payload), id).run();
    } catch (error) {
      if (isUniqueError(error)) return duplicate();
      console.error('Admin D1 update failed');
      return json(503, { error: 'Η αποθήκευση απέτυχε. Δοκιμάστε ξανά.' });
    }
    const emailSent = body.sendEmail === true ? await sendConfirmation(env, data, true) : false;
    return json(200, { id, emailSent });
  }

  if (request.method === 'DELETE') {
    await env.DB.prepare('DELETE FROM registrations WHERE id = ?').bind(id).run();
    return json(200, { id });
  }

  return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
}

export async function handleAdmin(request, env) {
  const path = new URL(request.url).pathname.replace(/\/+$/, '') || '/admin';
  if (!keyConfigured(env)) {
    return path.startsWith('/admin/api/')
      ? json(503, { error: 'Η πρόσβαση διαχείρισης δεν έχει ρυθμιστεί.' })
      : loginPage(503, 'Η πρόσβαση διαχείρισης δεν έχει ρυθμιστεί (EXPORT_ACCESS_KEY).');
  }

  if (path.startsWith('/admin/api/')) {
    try {
      return await api(request, env, path);
    } catch {
      console.error('Admin API request failed');
      return json(503, { error: 'Το αίτημα απέτυχε. Δοκιμάστε ξανά.' });
    }
  }

  if (path === '/admin/login' && request.method === 'POST') {
    const key = await readKey(request);
    if (!await keyMatches(env, key)) return loginPage(403, 'Το κλειδί δεν είναι σωστό.');
    return new Response(null, { status: 303, headers: {
      ...securityHeaders, Location: '/admin', 'Set-Cookie': sessionCookie(await createSession(env), SESSION_SECONDS)
    } });
  }

  if (path === '/admin/logout' && request.method === 'POST') {
    return new Response(null, { status: 303, headers: {
      ...securityHeaders, Location: '/admin', 'Set-Cookie': sessionCookie('', 0)
    } });
  }

  if (path === '/admin' && request.method === 'GET') {
    if (!await validSession(request, env)) return loginPage(200);
    const scriptNonce = nonce();
    return html(200, appPage(scriptNonce), scriptNonce);
  }

  return json(404, { error: 'Δεν βρέθηκε.' });
}

const OFFICES = {
  'ΕΝ ΕΝΕΡΓΕΙΑ': [
    'Μέγας Διδάσκαλος', 'Αναπληρωτής Μέγας Διδάσκαλος', 'Βοηθός Μέγας Διδάσκαλος',
    'Πρώτος Μέγας Επόπτης', 'Δεύτερος Μέγας Επόπτης', 'Μέγας Ευχέτης', 'Πρόεδρος ΣΓΥ',
    'Μέγας Νομοφύλαξ', 'Μέγας Γραμματεύς', 'Μέγας Καγκελάριος', 'Μέγας Θησαυροφύλαξ',
    'Μέγας Γραμμ. Εκπ/σεως', 'Πρόεδρος Μεγάλου Αγαθοεργού Σώματος', 'Μέγας Τελετάρχης',
    'Μέγας Ξιφοφόρος', 'Μέγας Επίτροπος Έργων', 'Αναπληρωτής Μέγας Γραμματεύς',
    'Αναπληρωτής Μέγας Καγκελάριος', 'Αναπληρωτής Μέγας Τελετάρχης',
    'Μέγας Έφορος Μουσείου & Βιβλιοθήκης', 'Πρώτος Μέγας Διάκονος', 'Δεύτερος Μέγας Διάκονος',
    'Βοηθός Μέγας Γραμματεύς', 'Βοηθός Μέγας Καγκελάριος', 'Μέγας Έφορος επί των Διασήμων',
    'Μέγας Οργανιστής', 'Μέγας Σημαιοφόρος', 'Μέγας Προσαγωγεύς', 'Μέγας Στεγαστής',
    'Μέγας Επιμελητής', 'Επ.ΜΔ. Αθηνών', 'Επ.ΜΔ Πειραιώς', 'Επ.ΜΔ Ιονίων Νήσων',
    'Περ.ΜΔ Κύπρου', 'Επ.ΜΔ Κεντρικής και Βορείου Ελλάδος',
    'Επ.ΜΔ Πελοποννήσου και Δυτικής Ελλάδος'
  ],
  'ΠΡΩΗΝ': [
    'ΠΡΩΗΝ ΜΕΓΑΣ ΔΙΔΑΣΚΑΛΟΣ', 'ΠΡΩΗΝ ΑΝΑΠΛΗΡΩΤΗΣ ΜΕΓΑΣ ΔΙΔΑΣΚΑΛΟΣ',
    'ΠΡΩΗΝ ΒΟΗΘΟΣ ΜΕΓΑΣ ΔΙΔΑΣΚΑΛΟΣ', 'ΠΡΩΗΝ ΜΕΓ. ΑΞ .', 'ΠΡΩΗΝ ΣΕΒΑΣΜΙΟΣ', 'ΑΛΛΟ'
  ],
  'ΟΥΔΕΝ': ['ΟΥΔΕΝ']
};

const PROVINCES = [
  ['ΑΘΗΝΩΝ', 'ΑΘΗΝΩΝ'], ['ΠΕΙΡΑΙΩΣ & ΑΙΓΑΙΟΥ', 'ΠΕΙΡΑΙΩΣ & ΑΙΓΑΙΟΥ'], ['ΙΟΝΙΩΝ ΝΗΣΩΝ', 'ΙΟΝΙΩΝ ΝΗΣΩΝ'],
  ['ΔΥΤΙΚΗΣ ΕΛΛΑΔΟΣ', 'ΔΥΤΙΚΗΣ ΕΛΛΑΔΟΣ'], ['ΚΕΝΤΡΙΚΗΣ & ΒΟΡΕΙΟΥ ΕΛΛΑΔΟΣ', 'ΚΕΝΤΡΙΚΗΣ & ΒΟΡΕΙΟΥ ΕΛΛΑΔΟΣ'],
  ['ΚΥΠΡΟΥ', 'Περιφέρεια ΚΥΠΡΟΥ'], ['ΣΤΟΑ ΚΕΝΤΡΟΥ', 'ΣΤΟΑ ΚΕΝΤΡΟΥ']
];

const SALUTATIONS = ['Σεβασμιότατε', 'Πανσεβάσμιε', 'Λίαν Σεβάσμιε', 'Σεβάσμιε', 'Αδελφέ'];

// JSON embedded in a <script> must not be able to close the element.
const embed = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');

function appPage(scriptNonce) {
  const config = { lodges: catalog.lodges, offices: OFFICES, provinces: PROVINCES, salutations: SALUTATIONS, assemblies: ASSEMBLIES };
  return `<!doctype html><html lang="el"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Διαχείριση εγγραφών</title>
<style>
:root{--ink:#102d52;--muted:#5a6b82;--line:#d6deea;--bg:#f1f4f9;--card:#fff;--brand:#123f78;--gold:#b8902f;--danger:#a32626;--ok:#1d6b3a}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
header{background:var(--brand);color:#fff;padding:.8rem 1rem;display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;border-bottom:3px solid var(--gold)}
header h1{font-size:1.1rem;margin:0;flex:1 1 14rem}header form{margin:0}
button,.btn{font:inherit;border-radius:.35rem;border:1px solid transparent;padding:.45rem .8rem;cursor:pointer;text-decoration:none;display:inline-block}
.primary{background:var(--brand);color:#fff}.light{background:#fff;color:var(--brand);border-color:#fff}
.ghost{background:transparent;color:#fff;border-color:#ffffff88}.outline{background:#fff;color:var(--brand);border-color:var(--line)}
.danger{background:#fff;color:var(--danger);border-color:#e7b9b9}
main{padding:1rem;max-width:110rem;margin:0 auto}
.toolbar{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;margin-bottom:.8rem}
.tabs{display:flex;gap:.3rem}.tab{background:#fff;border:1px solid var(--line);color:var(--ink)}
.tab[aria-selected=true]{background:var(--brand);color:#fff;border-color:var(--brand)}
input[type=search]{flex:1 1 16rem;font:inherit;padding:.45rem .7rem;border:1px solid var(--line);border-radius:.35rem;min-width:0}
.stats{display:flex;flex-wrap:wrap;gap:.6rem;margin-bottom:.8rem}
.stat{background:var(--card);border:1px solid var(--line);border-radius:.5rem;padding:.5rem .9rem;min-width:8rem}
.stat b{display:block;font-size:1.4rem}.stat span{color:var(--muted);font-size:.85rem}
.live{color:var(--muted);font-size:.85rem;margin-left:auto}
.wrap{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:.5rem}
table{border-collapse:collapse;width:100%;min-width:72rem}
th,td{padding:.45rem .6rem;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#f7f9fc;position:sticky;top:0;font-size:.85rem;color:var(--muted);cursor:pointer;user-select:none;white-space:nowrap}
tr:hover td{background:#fafcff}td.num{text-align:right}td.actions{white-space:nowrap}
td.actions button{padding:.25rem .55rem;font-size:.85rem}
.tag{font-size:.72rem;background:#efe4c6;color:#6b5114;border-radius:.25rem;padding:0 .3rem;margin-left:.3rem}
.empty{padding:2rem;text-align:center;color:var(--muted)}
dialog{border:0;border-radius:.6rem;padding:0;width:min(40rem,calc(100vw - 1.5rem));max-height:calc(100vh - 2rem);box-shadow:0 10px 40px #0005}
dialog::backdrop{background:#0b1d3555}
dialog form{padding:1.1rem 1.2rem;display:grid;grid-template-columns:1fr 1fr;gap:.55rem .9rem}
dialog h2{grid-column:1/-1;margin:0 0 .3rem;font-size:1.15rem}
.field{display:flex;flex-direction:column;gap:.2rem;font-size:.85rem;color:var(--muted)}
.field.full{grid-column:1/-1}
.field input,.field select{font:inherit;color:var(--ink);padding:.45rem .55rem;border:1px solid #b9c6d8;border-radius:.3rem;background:#fff;width:100%}
.check{grid-column:1/-1;display:flex;gap:.5rem;align-items:flex-start;color:var(--ink)}
.check input{margin-top:.25rem}
.form-actions{grid-column:1/-1;display:flex;justify-content:flex-end;gap:.5rem;margin-top:.3rem}
.form-error{grid-column:1/-1;color:var(--danger);font-weight:600;min-height:1.2em;margin:0}
#toast{position:fixed;left:50%;bottom:1rem;transform:translateX(-50%);background:var(--ink);color:#fff;padding:.6rem 1rem;border-radius:.4rem;
  box-shadow:0 4px 18px #0004;opacity:0;pointer-events:none;transition:opacity .2s;max-width:calc(100vw - 2rem)}
#toast.show{opacity:1}#toast.error{background:var(--danger)}
@media (max-width:640px){dialog form{grid-template-columns:1fr}header h1{flex-basis:100%}}
</style></head><body>
<header><h1>Διαχείριση εγγραφών δείπνου ΕΜΣΤΕ</h1>
<button class="light" id="add">+ Νέα εγγραφή</button>
<button class="ghost" id="refresh">Ανανέωση</button>
<a class="btn ghost" href="/export">Λήψη Excel</a>
<form method="post" action="/admin/logout"><button class="ghost">Αποσύνδεση</button></form></header>
<main>
<div class="toolbar"><div class="tabs" role="tablist" id="tabs"></div>
<input type="search" id="search" placeholder="Αναζήτηση: όνομα, κινητό, στοά, email…" aria-label="Αναζήτηση">
<span class="live" id="live">Φόρτωση…</span></div>
<div class="stats" id="stats"></div>
<div class="wrap"><table><thead><tr id="head"></tr></thead><tbody id="rows"></tbody></table><div class="empty" id="empty" hidden>Δεν υπάρχουν εγγραφές.</div></div>
</main>
<dialog id="dialog"><form id="form" novalidate>
<h2 id="form-title">Νέα εγγραφή</h2>
<label class="field full">Μεγάλη Συνέλευση<select name="assembly" required>
<option value="dec2026">Μεγάλη Συνέλευση 19ης Δεκεμβρίου 2026</option><option value="may2027">Μεγάλη Συνέλευση 15ης Μαΐου 2027</option></select></label>
<label class="field">Όνομα<input name="name" required maxlength="120"></label>
<label class="field">Επώνυμο<input name="surname" required maxlength="120"></label>
<label class="field">Προσφώνηση<select name="salutation" required></select></label>
<label class="field">Κατάσταση<select name="statusType" required></select></label>
<label class="field full">Βαθμός / Αξίωμα<select name="office" required></select></label>
<label class="field">Επαρχία / Περιφέρεια<select name="province" required></select></label>
<label class="field">Στοά<select name="lodge" required></select></label>
<label class="field">Συνοδοί<input name="partner" type="number" min="0" max="20" step="1" value="0" required></label>
<label class="field">Κινητό<input name="mobile" type="tel" inputmode="tel" required maxlength="20" placeholder="69XXXXXXXX"></label>
<label class="field full">Email<input name="email" type="email" required maxlength="200"></label>
<label class="check"><input type="checkbox" name="sendEmail" checked><span id="send-label">Αποστολή email επιβεβαίωσης στον Αδελφό</span></label>
<p class="form-error" id="form-error" role="alert"></p>
<div class="form-actions"><button type="button" class="outline" id="cancel">Ακύρωση</button><button class="primary" id="save">Αποθήκευση</button></div>
</form></dialog>
<div id="toast" role="status"></div>
<script nonce="${scriptNonce}">
const CONFIG = ${embed(config)};
const TITLES = { dec2026: 'DEC 2026', may2027: 'MAY 2027' };
const COLUMNS = [
  ['created', 'Ημερομηνία'], ['surname', 'Ονοματεπώνυμο'], ['salutation', 'Προσφώνηση'], ['office', 'Αξίωμα'],
  ['province', 'Επαρχία'], ['lodge', 'Στοά'], ['partner', 'Συνοδοί'], ['mobile', 'Κινητό'], ['email', 'Email']
];
const $ = id => document.getElementById(id);
const form = $('form');
const F = form.elements;
const state = { rows: [], tab: 'dec2026', search: '', sort: 'created', dir: -1, editing: null, emailReady: true, loading: false };
const api = (path, options = {}) => fetch('/admin/api/registrations' + path, {
  ...options, cache: 'no-store', credentials: 'same-origin',
  headers: { 'X-NGLG-Admin': '1', ...(options.body ? { 'Content-Type': 'application/json' } : {}) }
}).then(async response => {
  const body = await response.json().catch(() => ({}));
  if (response.status === 401) { location.reload(); throw new Error(body.error || 'Η σύνδεση έληξε.'); }
  if (!response.ok) throw new Error(body.error || 'Το αίτημα απέτυχε.');
  return body;
});
const lodgeLabel = item => item.lodge === 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ' ? 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ έτος Ιδρ. 1818'
  : item.lodge + (item.number !== '' && item.number != null ? ' υπ’ αριθμ. ' + item.number : '');
const fold = value => String(value ?? '').toLocaleLowerCase('el').normalize('NFD').replace(/[\\u0300-\\u036f]/g, '');
const dateFormat = new Intl.DateTimeFormat('el-GR', { timeZone: 'Europe/Athens', dateStyle: 'short', timeStyle: 'short' });
const formatDate = value => { const date = new Date(value); return isNaN(date) ? String(value || '') : dateFormat.format(date); };

let toastTimer;
function toast(message, error = false) {
  const element = $('toast');
  element.textContent = message;
  element.className = 'show' + (error ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { element.className = ''; }, error ? 7000 : 4500);
}

function fillSelect(select, options, value, placeholder) {
  select.replaceChildren();
  if (placeholder) select.add(new Option(placeholder, ''));
  for (const option of options) {
    const [optionValue, label] = Array.isArray(option) ? option : [option, option];
    select.add(new Option(label, optionValue));
  }
  if (value && ![...select.options].some(option => option.value === value)) select.add(new Option(value + ' (τρέχουσα τιμή)', value));
  select.value = value || '';
}

function updateOffices(value) {
  fillSelect(F.office, CONFIG.offices[F.statusType.value] || [], value, '-- Επιλέξτε Αξίωμα --');
  if (F.statusType.value === 'ΟΥΔΕΝ') F.office.value = 'ΟΥΔΕΝ';
}
function updateLodges(value) {
  const province = fold(F.province.value);
  const lodges = CONFIG.lodges.filter(item => fold(item.province) === province || fold(item.registrationProvince) === province);
  fillSelect(F.lodge, lodges.map(lodgeLabel), value, '-- Επιλέξτε Στοά --');
}
F.statusType.addEventListener('change', () => updateOffices(''));
F.province.addEventListener('change', () => updateLodges(''));
F.lodge.addEventListener('change', () => {
  const item = CONFIG.lodges.find(lodge => lodgeLabel(lodge) === F.lodge.value);
  if (item?.registrationProvince && F.province.value !== item.registrationProvince) {
    const lodge = F.lodge.value;
    F.province.value = item.registrationProvince;
    updateLodges(lodge);
  }
});

function openForm(row) {
  state.editing = row ? row.id : null;
  $('form-title').textContent = row ? 'Επεξεργασία εγγραφής #' + row.id : 'Νέα εγγραφή';
  $('form-error').textContent = '';
  const data = row || { assembly: state.tab, partner: 0 };
  F.assembly.value = data.assembly || state.tab;
  for (const key of ['name', 'surname', 'mobile', 'email']) F[key].value = data[key] || '';
  F.partner.value = data.partner ?? 0;
  fillSelect(F.salutation, CONFIG.salutations, data.salutation, '-- Επιλέξτε --');
  fillSelect(F.statusType, Object.keys(CONFIG.offices), data.statusType, '-- Επιλέξτε --');
  updateOffices(data.office);
  fillSelect(F.province, CONFIG.provinces, data.province, '-- Επιλέξτε Επαρχία --');
  updateLodges(data.lodge);
  F.sendEmail.checked = state.emailReady;
  F.sendEmail.disabled = !state.emailReady;
  $('send-label').textContent = !state.emailReady ? 'Το Gmail δεν έχει ρυθμιστεί, δεν θα σταλεί email'
    : row ? 'Αποστολή email ενημέρωσης με τα νέα στοιχεία στον Αδελφό' : 'Αποστολή email επιβεβαίωσης στον Αδελφό';
  $('dialog').showModal();
  F.name.focus();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const missing = [...form.elements].find(element => element.required && !String(element.value).trim());
  if (missing) { $('form-error').textContent = 'Συμπληρώστε όλα τα πεδία.'; missing.focus(); return; }
  const data = {};
  for (const key of ['assembly', 'name', 'surname', 'salutation', 'statusType', 'office', 'province', 'lodge', 'partner', 'mobile', 'email']) {
    data[key] = key === 'partner' ? Number(F.partner.value) : F[key].value.trim();
  }
  const sendEmail = F.sendEmail.checked && !F.sendEmail.disabled;
  $('save').disabled = true;
  $('form-error').textContent = '';
  try {
    const editing = state.editing;
    const result = await api(editing ? '/' + editing : '', { method: editing ? 'PUT' : 'POST', body: JSON.stringify({ data, sendEmail }) });
    $('dialog').close();
    const action = editing ? 'Η εγγραφή ενημερώθηκε.' : 'Η εγγραφή καταχωρίστηκε.';
    if (sendEmail && !result.emailSent) toast(action + ' Το email ΔΕΝ στάλθηκε, ελέγξτε τη διεύθυνση.', true);
    else toast(action + (sendEmail ? ' Στάλθηκε email στο ' + data.email + '.' : ''));
    state.tab = data.assembly;
    await load();
  } catch (error) {
    $('form-error').textContent = error.message;
  } finally {
    $('save').disabled = false;
  }
});
$('cancel').addEventListener('click', () => $('dialog').close());
$('add').addEventListener('click', () => openForm(null));
$('refresh').addEventListener('click', () => load(true));
$('search').addEventListener('input', event => { state.search = fold(event.target.value.trim()); render(); });

async function remove(row) {
  if (!confirm('Διαγραφή της εγγραφής του ' + row.name + ' ' + row.surname + ' (' + row.mobile + ');\\nΔεν αναιρείται.')) return;
  try {
    await api('/' + row.id, { method: 'DELETE' });
    toast('Η εγγραφή διαγράφηκε.');
    await load();
  } catch (error) { toast(error.message, true); }
}

function cell(text, className) {
  const td = document.createElement('td');
  td.textContent = text ?? '';
  if (className) td.className = className;
  return td;
}

function render() {
  const tabs = $('tabs');
  tabs.replaceChildren(...CONFIG.assemblies.map(key => {
    const button = document.createElement('button');
    button.className = 'tab'; button.type = 'button'; button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(key === state.tab));
    button.textContent = TITLES[key] + ' (' + state.rows.filter(row => row.assembly === key).length + ')';
    button.addEventListener('click', () => { state.tab = key; render(); });
    return button;
  }));

  const inTab = state.rows.filter(row => row.assembly === state.tab);
  const partners = inTab.reduce((sum, row) => sum + (Number(row.partner) || 0), 0);
  const stats = [[inTab.length, 'Εγγραφές'], [partners, 'Συνοδοί'], [inTab.length + partners, 'Σύνολο ατόμων']];
  $('stats').replaceChildren(...stats.map(([value, label]) => {
    const box = document.createElement('div'); box.className = 'stat';
    const strong = document.createElement('b'); strong.textContent = value;
    const span = document.createElement('span'); span.textContent = label;
    box.append(strong, span); return box;
  }));

  $('head').replaceChildren(...COLUMNS.map(([key, label]) => {
    const th = document.createElement('th');
    th.textContent = label + (state.sort === key ? (state.dir > 0 ? ' ▲' : ' ▼') : '');
    th.addEventListener('click', () => { state.dir = state.sort === key ? -state.dir : 1; state.sort = key; render(); });
    return th;
  }), Object.assign(document.createElement('th'), { textContent: '' }));

  const visible = inTab.filter(row => !state.search ||
    fold([row.name, row.surname, row.mobile, row.email, row.lodge, row.province, row.office].join(' ')).includes(state.search));
  const key = state.sort;
  visible.sort((a, b) => {
    const x = key === 'partner' ? Number(a[key]) || 0 : key === 'surname' ? fold(a.surname + ' ' + a.name) : fold(a[key]);
    const y = key === 'partner' ? Number(b[key]) || 0 : key === 'surname' ? fold(b.surname + ' ' + b.name) : fold(b[key]);
    return (x < y ? -1 : x > y ? 1 : a.id - b.id) * state.dir;
  });

  $('rows').replaceChildren(...visible.map(row => {
    const tr = document.createElement('tr');
    const name = cell(row.name + ' ' + row.surname);
    if (row.source === 'admin') name.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'χειροκίνητη' }));
    if (row.updatedAt) name.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'τροποποιήθηκε', title: formatDate(row.updatedAt) }));
    tr.append(cell(formatDate(row.created)), name, cell(row.salutation),
      cell([row.statusType, row.office].filter(Boolean).join(' - ')), cell(row.province), cell(row.lodge),
      cell(row.partner ?? 0, 'num'), cell(row.mobile), cell(row.email));
    const actions = cell('', 'actions');
    const edit = Object.assign(document.createElement('button'), { className: 'outline', type: 'button', textContent: 'Επεξεργασία' });
    edit.addEventListener('click', () => openForm(row));
    const del = Object.assign(document.createElement('button'), { className: 'danger', type: 'button', textContent: 'Διαγραφή' });
    del.addEventListener('click', () => remove(row));
    actions.append(edit, ' ', del);
    tr.append(actions);
    return tr;
  }));
  $('empty').hidden = visible.length > 0;
}

async function load(manual = false) {
  if (state.loading) return;
  state.loading = true;
  try {
    const result = await api('');
    state.rows = result.rows;
    state.emailReady = result.emailReady;
    $('live').textContent = 'Ενημερώθηκε ' + new Date().toLocaleTimeString('el-GR') + ' · αυτόματη ανανέωση κάθε 30″';
    render();
    if (manual) toast('Η λίστα ανανεώθηκε.');
  } catch (error) {
    $('live').textContent = 'Σφάλμα φόρτωσης';
    toast(error.message, true);
  } finally {
    state.loading = false;
  }
}

setInterval(() => { if (!$('dialog').open && document.visibilityState === 'visible') load(); }, 30000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && !$('dialog').open) load(); });
load();
</script></body></html>`;
}
