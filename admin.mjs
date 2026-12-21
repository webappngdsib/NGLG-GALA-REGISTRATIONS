import catalog from './public/catalog.json' with { type: 'json' };
import { confirmation } from './reports.mjs';
import { validate } from './validate.mjs';
import { gmailConfigured } from './gmail.mjs';
import { deliverConfirmation, confirmationStates } from './confirm-mail.mjs';
import { provinceReport } from './province-report.mjs';
import { importOldForm, importPage } from './import-old.mjs';
import { getEvents, eventIds, eventSqlList } from './events.mjs';
import { eventsApi, eventsPage } from './admin-events.mjs';

// Private management page for registrations. Access uses the same secret as
// /export (EXPORT_ACCESS_KEY). After sign-in a signed, HttpOnly cookie keeps
// the session for a few hours, so the key never appears in a URL.

const COOKIE = '__Host-nglg_admin';
const SESSION_SECONDS = 8 * 60 * 60;
// The province report is read-only and shows no phones or emails, so a device
// that entered the key once keeps access to it for a year (until the key changes).
const REPORT_COOKIE = '__Host-nglg_report';
const REPORT_SECONDS = 365 * 24 * 60 * 60;
const TRACKED_FIELDS = ['assembly', 'name', 'surname', 'salutation', 'statusType', 'office', 'province', 'lodge', 'partner', 'meal', 'notes', 'mobile', 'email'];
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

async function createSession(env, purpose = 'session', seconds = SESSION_SECONDS) {
  const expires = Math.floor(Date.now() / 1000) + seconds;
  return expires + '.' + hex(await hmac(env, purpose + ':' + expires));
}

async function validSession(request, env, purpose = 'session', name = COOKIE) {
  if (!keyConfigured(env)) return false;
  const cookie = (request.headers.get('Cookie') || '').split(/;\s*/)
    .find(part => part.startsWith(name + '='))?.slice(name.length + 1);
  const match = /^(\d{10})\.([a-f0-9]{64})$/.exec(cookie || '');
  if (!match || Number(match[1]) <= Date.now() / 1000) return false;
  const expected = await hmac(env, purpose + ':' + match[1]);
  const actual = Uint8Array.from(match[2].match(/../g), byte => parseInt(byte, 16));
  return sameBytes(actual, expected);
}

const sessionCookie = (value, maxAge, name = COOKIE, sameSite = 'Strict') =>
  `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=${sameSite}; Max-Age=${maxAge}`;
const reportAccess = async (request, env) =>
  await validSession(request, env, 'report', REPORT_COOKIE) || await validSession(request, env);
// Only return to pages of this site after sign-in.
const safeNext = value => typeof value === 'string' && /^\/admin(\/report|\/events)?(\?[^#]*)?$/.test(value) ? value : '/admin';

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

function loginPage(status, message = '', next = '/admin', info = false) {
  return html(status, `<!doctype html><html lang="el"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Διαχείριση εγγραφών</title>
<style>body{font:1rem system-ui,sans-serif;background:#f1f4f9;color:#102d52;margin:0;padding:1rem}
main{max-width:28rem;margin:8vh auto;background:#fff;padding:1.5rem;border-radius:.75rem;box-shadow:0 2px 12px #102d5222}
h1{font-size:1.4rem;margin-top:0}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.7rem;margin-top:.5rem}
input{border:1px solid #9fb0c8;border-radius:.3rem}button{color:#fff;background:#123f78;border:0;border-radius:.3rem;cursor:pointer;margin-top:1rem}
p[role]{color:#942b1f;font-weight:600}.info{background:#eef4fc;border-left:4px solid #123f78;padding:.6rem .8rem}</style>
<main><h1>Διαχείριση εγγραφών ΕΜΣΤΕ</h1>
${message ? (info ? '<p class="info">' : '<p role="alert">') + escapeHtml(message) + '</p>' : ''}
<form method="post" action="/admin/login"><input type="hidden" name="next" value="${escapeHtml(next)}"><label for="key">Κλειδί πρόσβασης</label>
<input id="key" name="key" type="password" autocomplete="current-password" required maxlength="256" autofocus>
<button>Είσοδος</button></form></main></html>`);
}

async function readForm(request) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '') ||
      Number(request.headers.get('Content-Length')) > 4000) return null;
  return request.formData();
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

async function sendConfirmation(env, id, data, updated) {
  try {
    return await deliverConfirmation(env, id, data, { updated });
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

  if (path === '/admin/api/import' && request.method === 'POST') return importOldForm(request, env, json);
  if (path === '/admin/api/events' || path.startsWith('/admin/api/events/')) return eventsApi(request, env, path, json);

  if (path === '/admin/api/registrations' && request.method === 'GET') {
    const rows = [];
    let lastId = 0;
    for (;;) {
      const { results } = await env.DB.prepare(
        `SELECT id, assembly, mobile, created, payload FROM registrations WHERE id > ? AND assembly IN (${eventSqlList()}) ORDER BY id LIMIT 500`
      ).bind(lastId).all();
      rows.push(...results.map(rowView));
      if (results.length < 500) break;
      lastId = results.at(-1).id;
    }
    const mail = await confirmationStates(env);
    for (const row of rows) {
      const entry = mail.get(row.id);
      if (entry) row.mail = { state: entry.state, attempts: entry.attempts, updated: entry.updated };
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
    const emailSent = body.sendEmail === true ? await sendConfirmation(env, row.id, data, false) : false;
    return json(201, { id: row.id, emailSent });
  }

  const match = /^\/admin\/api\/registrations\/(\d{1,12})$/.exec(path);
  if (!match) return json(404, { error: 'Δεν βρέθηκε.' });
  const id = Number(match[1]);
  const existing = await env.DB.prepare(
    `SELECT id, payload FROM registrations WHERE id = ? AND assembly IN (${eventSqlList()})`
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
    // Keep the value each field had before its first admin change, so the
    // page can mark fields that differ from what was originally registered.
    const original = { ...(previous.original || {}) };
    for (const field of TRACKED_FIELDS) {
      if (!Object.hasOwn(original, field) && String(previous[field] ?? '') !== String(data[field] ?? '')) {
        original[field] = previous[field] ?? '';
      }
    }
    for (const field of Object.keys(original)) {
      if (!TRACKED_FIELDS.includes(field) || String(original[field] ?? '') === String(data[field] ?? '')) delete original[field];
    }
    const payload = {
      ...data,
      ...(previous.source ? { source: previous.source } : {}),
      ...(Object.keys(original).length ? { original } : {}),
      updatedAt: new Date().toISOString()
    };
    try {
      await env.DB.prepare('UPDATE registrations SET assembly = ?, mobile = ?, payload = ? WHERE id = ?')
        .bind(data.assembly, data.mobile, JSON.stringify(payload), id).run();
    } catch (error) {
      if (isUniqueError(error)) return duplicate();
      console.error('Admin D1 update failed');
      return json(503, { error: 'Η αποθήκευση απέτυχε. Δοκιμάστε ξανά.' });
    }
    const emailSent = body.sendEmail === true ? await sendConfirmation(env, id, data, true) : false;
    return json(200, { id, emailSent });
  }

  if (request.method === 'DELETE') {
    // Καμία εγγραφή δεν χάνεται: πριν τη διαγραφή αντιγράφεται στο αρχείο
    // deleted_registrations (επαναφορά μόνο από τη βάση, αν χρειαστεί).
    await env.DB.prepare(`CREATE TABLE IF NOT EXISTS deleted_registrations (
      id INTEGER PRIMARY KEY, assembly TEXT NOT NULL, mobile TEXT NOT NULL, created TEXT NOT NULL,
      payload TEXT NOT NULL, deleted TEXT NOT NULL)`).run();
    await env.DB.batch([
      env.DB.prepare(`INSERT OR REPLACE INTO deleted_registrations (id, assembly, mobile, created, payload, deleted)
        SELECT id, assembly, mobile, created, payload, ? FROM registrations WHERE id = ?`).bind(new Date().toISOString(), id),
      env.DB.prepare('DELETE FROM registrations WHERE id = ?').bind(id)
    ]);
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
    const form = await readForm(request);
    const next = safeNext(form?.get('next'));
    if (!await keyMatches(env, form?.get('key'))) return loginPage(403, 'Το κλειδί δεν είναι σωστό.', next);
    const headers = new Headers({ ...securityHeaders, Location: next });
    headers.append('Set-Cookie', sessionCookie(await createSession(env), SESSION_SECONDS));
    headers.append('Set-Cookie', sessionCookie(await createSession(env, 'report', REPORT_SECONDS), REPORT_SECONDS, REPORT_COOKIE, 'Lax'));
    return new Response(null, { status: 303, headers });
  }

  if (path === '/admin/logout' && request.method === 'POST') {
    return new Response(null, { status: 303, headers: {
      ...securityHeaders, Location: '/admin', 'Set-Cookie': sessionCookie('', 0)
    } });
  }

  if (path === '/admin/report' && request.method === 'GET') {
    if (!await reportAccess(request, env)) {
      const url = new URL(request.url);
      return loginPage(200, 'Βάλτε το κλειδί μία φορά. Η συσκευή θα θυμάται την πρόσβαση στην αναφορά για 1 χρόνο.', url.pathname + url.search, true);
    }
    const scriptNonce = nonce();
    try {
      return html(200, await provinceReport(env, new URL(request.url), scriptNonce), scriptNonce);
    } catch {
      console.error('Province report failed');
      return loginPage(503, 'Η αναφορά δεν φορτώθηκε. Δοκιμάστε ξανά.');
    }
  }

  if (path === '/admin/import' && request.method === 'GET') {
    if (!await validSession(request, env)) return loginPage(200, '', '/admin');
    const scriptNonce = nonce();
    return html(200, importPage(scriptNonce), scriptNonce);
  }

  if (path === '/admin/events' && request.method === 'GET') {
    if (!await validSession(request, env)) return loginPage(200, '', '/admin/events');
    const scriptNonce = nonce();
    return html(200, eventsPage(scriptNonce), scriptNonce);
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
    'Επ.ΜΔ Πελοποννήσου και Δυτικής Ελλάδος',
    // Ιδιότητες που ορίζει η Μεγάλη Γραμματεία από το /admin (δεν υπάρχουν στη φόρμα).
    'Σεβάσμιος', "Μεγ. Επαρχ. Α' Επόπτης", "Μεγ. Επαρχ. Β' Επόπτης"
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
  const config = { lodges: catalog.lodges, offices: OFFICES, provinces: PROVINCES, salutations: SALUTATIONS, assemblies: eventIds(),
    titles: Object.fromEntries(getEvents().map(event => [event.id, event.short])) };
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
input[type=search]{font:inherit;padding:.55rem .8rem;font-size:1rem;border:1px solid var(--line);border-radius:.35rem;min-width:0}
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
mark{background:#ffe27a;color:inherit;border-radius:.15rem;padding:0 .05rem}
.changed{color:#c40000!important;font-weight:700!important}
.field.changed input,.field.changed select{color:#c40000;font-weight:700;border-color:#c40000}
.was{color:#c40000;font-size:.75rem;font-weight:400}
.lodge-box{flex:0 1 22rem;display:flex;flex-direction:column;gap:.2rem;min-width:0}
.lodge-box select{font:inherit;font-size:1rem;padding:.5rem .6rem;border:1px solid var(--line);border-radius:.35rem;background:#fff;color:var(--ink);width:100%}
.lodge-box select.active{border:2px solid var(--gold);background:#fffbea;font-weight:600}
.lodge-bar{display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;background:#fffbea;border:1px solid #ead8a4;border-radius:.5rem;padding:.6rem .9rem;margin-bottom:.8rem}
.lodge-bar[hidden]{display:none}
.lodge-bar h2{font-size:1.05rem;margin:0;flex:1 1 16rem}
.lodge-bar button{padding:.35rem .7rem}
.lodge-link{background:none;border:0;padding:0;font:inherit;color:inherit;text-align:left;cursor:pointer;text-decoration:underline dotted #9fb0c8;text-underline-offset:3px}
.lodge-link:hover{color:var(--brand);text-decoration-color:var(--brand)}
.search-box{flex:1 1 18rem;display:flex;flex-direction:column;gap:.2rem;min-width:0}
.search-box input{width:100%}
.hint{color:var(--muted);font-size:.8rem}
.legend{color:var(--muted);font-size:.85rem;align-self:center}
.legend b{color:#c40000}
tr.only td{background:#fffbea}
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
<header><h1>Διαχείριση εγγραφών ΕΜΣΤΕ</h1>
<button class="light" id="add">+ Νέα εγγραφή</button>
<button class="ghost" id="refresh">Ανανέωση</button>
<a class="btn ghost" href="/admin/report?province=%CE%99%CE%9F%CE%9D%CE%99%CE%A9%CE%9D%20%CE%9D%CE%97%CE%A3%CE%A9%CE%9D">Αναφορά Επαρχίας</a>
<a class="btn light" href="/admin/events">Εκδηλώσεις</a>
<a class="btn ghost" href="/admin/import">Εισαγωγή από παλιά φόρμα</a>
<a class="btn ghost" href="/export">Λήψη Excel</a>
<form method="post" action="/admin/logout"><button class="ghost">Αποσύνδεση</button></form></header>
<main>
<div class="toolbar"><div class="tabs" role="tablist" id="tabs"></div>
<div class="search-box"><input type="search" id="search" autocomplete="off" autofocus
placeholder="Βρες Αδελφό: επώνυμο, όνομα ή κινητό (π.χ. «παπαδ γιωρ», «papadopoulos», «6944»)" aria-label="Αναζήτηση" aria-describedby="hint">
<span class="hint" id="hint">Χωρίς τόνους, με ελληνικά ή greeklish, με οποιαδήποτε σειρά. Enter = επεξεργασία όταν βρεθεί ένας · Esc = καθάρισμα</span></div>
<div class="lodge-box"><select id="lodge-filter" aria-label="Φίλτρο Στοάς" aria-describedby="lodge-hint"></select>
<span class="hint" id="lodge-hint">Επιλέξτε Στοά για να δείτε τα μέλη της στο δείπνο</span></div>
<span class="live" id="live">Φόρτωση…</span></div>
<div class="lodge-bar" id="lodge-bar" hidden><h2 id="lodge-title"></h2>
<button type="button" class="primary" id="lodge-add">+ Νέο μέλος αυτής της Στοάς</button>
<button type="button" class="outline" id="lodge-clear">✕ Όλες οι Στοές</button></div>
<div class="stats" id="stats"></div>
<div class="wrap"><table><thead><tr id="head"></tr></thead><tbody id="rows"></tbody></table><div class="empty" id="empty" hidden>Δεν υπάρχουν εγγραφές.</div></div>
</main>
<dialog id="dialog"><form id="form" novalidate>
<h2 id="form-title">Νέα εγγραφή</h2>
<label class="field full">Εκδήλωση<select name="assembly" required>
${getEvents().map(event => `<option value="${event.id}">${escapeHtml(event.title + ' — ' + event.dateLine)}</option>`).join('')}</select></label>
<label class="field">Όνομα<input name="name" required maxlength="120"></label>
<label class="field">Επώνυμο<input name="surname" required maxlength="120"></label>
<label class="field">Προσφώνηση<select name="salutation" required></select></label>
<label class="field">Κατάσταση<select name="statusType" required></select></label>
<label class="field full">Βαθμός / Αξίωμα<select name="office" required></select></label>
<label class="field">Επαρχία / Περιφέρεια<select name="province" required></select></label>
<label class="field">Στοά<select name="lodge" required></select></label>
<label class="field">Συνοδοί<input name="partner" type="number" min="0" max="10" step="1" value="0" required></label>
<label class="field">Γεύμα<select name="meal"><option value="">— (δεν αφορά)</option><option>ΝΑΙ</option><option>ΟΧΙ</option></select></label>
<label class="field">Κινητό<input name="mobile" type="tel" inputmode="tel" required maxlength="20" placeholder="69XXXXXXXX"></label>
<label class="field full">Email<input name="email" type="email" required maxlength="200"></label>
<label class="field full">Σημειώσεις<input name="notes" maxlength="250" placeholder="π.χ. διατροφικές ανάγκες"></label>
<label class="check"><input type="checkbox" name="sendEmail" checked><span id="send-label">Αποστολή email επιβεβαίωσης στον Αδελφό</span></label>
<p class="form-error" id="form-error" role="alert"></p>
<div class="form-actions"><button type="button" class="outline" id="cancel">Ακύρωση</button><button class="primary" id="save">Αποθήκευση</button></div>
</form></dialog>
<div id="toast" role="status"></div>
<script nonce="${scriptNonce}">
const CONFIG = ${embed(config)};
const TITLES = CONFIG.titles;
const COLUMNS = [
  ['created', 'Ημερομηνία'], ['surname', 'Ονοματεπώνυμο'], ['salutation', 'Προσφώνηση'], ['office', 'Αξίωμα'],
  ['province', 'Επαρχία'], ['lodge', 'Στοά'], ['partner', 'Συνοδοί'], ['meal', 'Γεύμα'], ['mobile', 'Κινητό'], ['email', 'Email'], ['notes', 'Σημειώσεις']
];
const $ = id => document.getElementById(id);
const form = $('form');
const F = form.elements;
const state = { rows: [], tab: 'dec2026', lodge: '', search: [], shown: [], sort: 'created', dir: -1, editing: null, emailReady: true, loading: false };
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
// Smart search: ignores accents, case and word order, accepts Greeklish
// (e.g. "dimitris", "papadopoulos") and forgives common spelling slips
// between letters that sound the same (η/ι/υ/ει/οι, ο/ω, ε/αι, double letters).
const SOUND = {
  'α':'a','β':'v','γ':'g','δ':'d','ε':'e','ζ':'z','η':'i','θ':'8','ι':'i','κ':'k','λ':'l','μ':'m','ν':'n',
  'ξ':'x','ο':'o','π':'p','ρ':'r','σ':'s','ς':'s','τ':'t','υ':'i','φ':'f','χ':'x','ψ':'ps','ω':'o',
  'a':'a','b':'b','c':'k','d':'d','e':'e','f':'f','g':'g','h':'i','i':'i','j':'g','k':'k','l':'l','m':'m','n':'n',
  'o':'o','p':'p','q':'k','r':'r','s':'s','t':'t','u':'i','v':'v','w':'o','x':'x','y':'i','z':'z'
};
const PAIRS = {
  'ου':'u','ει':'i','οι':'i','αι':'e','ευ':'ev','αυ':'av','γγ':'g','γκ':'g','μπ':'b','ντ':'d','τσ':'ts','τζ':'tz',
  'ou':'u','ei':'i','oi':'i','ai':'e','ev':'ev','av':'av','th':'8','ch':'x','ph':'f','ks':'x','mp':'b','nt':'d','ts':'ts','tz':'tz','gk':'g','gg':'g'
};
const VOWELS = 'aeiou';
function bare(text) {
  return String(text ?? '').normalize('NFD').replace(/[^0-9A-Za-zΑ-Ωα-ως̀-ͯ]/g, ' ')
    .replace(/[̀-ͯ]/g, '').toLocaleLowerCase('el');
}
// Returns the phonetic key of a text plus, for every key letter, the span of
// original characters it came from, so matches can be highlighted.
function skeleton(text) {
  const source = String(text ?? '');
  const plain = [];
  const origin = [];
  // Strip accents one original character at a time to keep positions.
  for (let i = 0; i < source.length; i++) {
    const letter = bare(source[i]);
    for (const ch of letter) { plain.push(ch); origin.push(i); }
  }
  let key = '';
  const from = [];
  const to = [];
  for (let i = 0; i < plain.length;) {
    let sound = PAIRS[plain[i] + (plain[i + 1] || '')];
    let width = 2;
    if (!sound) { sound = SOUND[plain[i]] ?? (/[0-9]/.test(plain[i]) ? plain[i] : ''); width = 1; }
    for (const ch of sound) {
      const last = key[key.length - 1];
      if (last === ch && !VOWELS.includes(ch) && !/[0-9]/.test(ch)) { to[to.length - 1] = origin[i + width - 1] + 1; continue; }
      key += ch; from.push(origin[i]); to.push(origin[i + width - 1] + 1);
    }
    if (!sound && plain[i] === ' ') { /* word gap: nothing to add */ }
    i += width;
  }
  return { key, from, to };
}
// Best approximate occurrence of pattern inside text (edit distance with a
// free start), or null when it needs more than maxErrors changes.
function fuzzyFind(text, pattern, maxErrors) {
  const m = pattern.length;
  let previous = Array.from({ length: m + 1 }, (_, i) => i);
  let previousStart = new Array(m + 1).fill(0);
  let best = null;
  for (let j = 1; j <= text.length; j++) {
    const current = [0];
    const currentStart = [j];
    for (let i = 1; i <= m; i++) {
      const substitute = previous[i - 1] + (pattern[i - 1] === text[j - 1] ? 0 : 1);
      const skipText = previous[i] + 1;
      const skipPattern = current[i - 1] + 1;
      const value = Math.min(substitute, skipText, skipPattern);
      current.push(value);
      currentStart.push(value === substitute ? (i === 1 ? j - 1 : previousStart[i - 1]) : value === skipText ? previousStart[i] : currentStart[i - 1]);
    }
    if (current[m] <= maxErrors && (!best || current[m] < best.distance)) best = { distance: current[m], start: currentStart[m], end: j };
    previous = current;
    previousStart = currentStart;
  }
  return best;
}
const SEARCH_FIELDS = ['surname', 'name', 'mobile', 'lodge', 'email', 'office', 'province'];
function prepareSearch(row) {
  if (row._search) return row._search;
  const fields = {};
  for (const field of SEARCH_FIELDS) fields[field] = skeleton(row[field]);
  fields.mobile = { key: String(row.mobile || ''), from: [...String(row.mobile || '')].map((_, i) => i), to: [...String(row.mobile || '')].map((_, i) => i + 1) };
  return (row._search = fields);
}
// Every word typed must match somewhere. Returns a score (higher = better)
// and the character ranges to highlight, or null when the row does not match.
function matchRow(row, tokens) {
  const fields = prepareSearch(row);
  const marks = {};
  let score = 0;
  for (const token of tokens) {
    let best = null;
    for (const [index, field] of SEARCH_FIELDS.entries()) {
      const text = fields[field];
      const position = text.key.indexOf(token);
      if (position < 0) continue;
      const atStart = position === 0 ? 4 : 0;
      const fieldWeight = field === 'surname' || field === 'name' ? 6 : field === 'mobile' ? 5 : 1;
      const value = fieldWeight + atStart - index * 0.1;
      if (!best || value > best.value) best = { field, position, value };
    }
    if (!best && token.length >= 6 && !/^[0-9]+$/.test(token)) {
      // No exact hit: allow one or two different letters (Δημήτρης ~ Δημήτριος,
      // Γιώργος ~ Γεώργιος, typing slips), ranked below exact matches.
      const allowed = token.length >= 8 ? 2 : 1;
      for (const [index, field] of SEARCH_FIELDS.entries()) {
        if (!['surname', 'name', 'lodge'].includes(field)) continue;
        const found = fuzzyFind(fields[field].key, token, allowed);
        if (!found) continue;
        const fieldWeight = field === 'surname' || field === 'name' ? 6 : 1;
        const value = fieldWeight - 2 * found.distance - index * 0.1;
        if (!best || value > best.value) best = { field, position: found.start, length: found.end - found.start, value };
      }
    }
    if (!best) return null;
    score += best.value;
    const text = fields[best.field];
    const length = best.length ?? token.length;
    if (length > 0) (marks[best.field] ||= []).push([text.from[best.position], text.to[best.position + length - 1]]);
  }
  return { score, marks };
}
function searchTokens(query) {
  return bare(query).split(/\\s+/).filter(Boolean).map(word => /^[0-9]+$/.test(word) ? word : skeleton(word).key).filter(Boolean);
}
// Builds text with <mark> around matched parts (DOM only, no HTML strings).
function highlighted(text, ranges) {
  const value = String(text ?? '');
  const fragment = document.createDocumentFragment();
  if (!ranges?.length) { fragment.append(value); return fragment; }
  const merged = ranges.slice().sort((a, b) => a[0] - b[0]).reduce((list, range) => {
    const last = list[list.length - 1];
    if (last && range[0] <= last[1]) last[1] = Math.max(last[1], range[1]); else list.push(range.slice());
    return list;
  }, []);
  let at = 0;
  for (const [start, end] of merged) {
    if (start > at) fragment.append(value.slice(at, start));
    fragment.append(Object.assign(document.createElement('mark'), { textContent: value.slice(start, end) }));
    at = end;
  }
  if (at < value.length) fragment.append(value.slice(at));
  return fragment;
}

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
  const lodgeItem = !row && state.lodge ? CONFIG.lodges.find(item => lodgeLabel(item) === state.lodge) : null;
  const lodgeRow = !row && state.lodge ? state.rows.find(item => item.lodge === state.lodge) : null;
  const data = row || { assembly: state.tab, partner: 0, lodge: state.lodge || '',
    province: lodgeRow?.province || lodgeItem?.registrationProvince || lodgeItem?.province || '' };
  F.assembly.value = data.assembly || state.tab;
  for (const key of ['name', 'surname', 'mobile', 'email', 'meal', 'notes']) F[key].value = data[key] || '';
  F.partner.value = data.partner ?? 0;
  fillSelect(F.salutation, CONFIG.salutations, data.salutation, '-- Επιλέξτε --');
  fillSelect(F.statusType, Object.keys(CONFIG.offices), data.statusType, '-- Επιλέξτε --');
  updateOffices(data.office);
  fillSelect(F.province, CONFIG.provinces, data.province, '-- Επιλέξτε Επαρχία --');
  updateLodges(data.lodge);
  for (const label of form.querySelectorAll('.field')) {
    label.classList.remove('changed');
    label.querySelector('.was')?.remove();
  }
  for (const [key, before] of Object.entries(row?.original || {})) {
    const label = F[key]?.closest('.field');
    if (!label) continue;
    label.classList.add('changed');
    const was = document.createElement('span');
    was.className = 'was';
    was.textContent = 'Αρχικά: ' + (key === 'assembly' ? TITLES[before] || before : before === '' ? '(κενό)' : before);
    label.append(was);
  }
  F.sendEmail.checked = state.emailReady;
  F.sendEmail.disabled = !state.emailReady;
  $('send-label').textContent = !state.emailReady ? 'Το Gmail δεν έχει ρυθμιστεί, δεν θα σταλεί email'
    : row ? 'Αποστολή email ενημέρωσης με τα νέα στοιχεία στον Αδελφό' : 'Αποστολή email επιβεβαίωσης στον Αδελφό';
  $('dialog').showModal();
  F.name.focus();
  F.name.select();
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const missing = [...form.elements].find(element => element.required && !String(element.value).trim());
  if (missing) { $('form-error').textContent = 'Συμπληρώστε όλα τα πεδία.'; missing.focus(); return; }
  const data = {};
  for (const key of ['assembly', 'name', 'surname', 'salutation', 'statusType', 'office', 'province', 'lodge', 'partner', 'meal', 'notes', 'mobile', 'email']) {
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
    $('search').focus();
    $('search').select();
  } catch (error) {
    $('form-error').textContent = error.message;
  } finally {
    $('save').disabled = false;
  }
});
$('cancel').addEventListener('click', () => $('dialog').close());
$('add').addEventListener('click', () => openForm(null));
$('refresh').addEventListener('click', () => load(true));
$('search').addEventListener('input', event => {
  state.search = searchTokens(event.target.value);
  // Jump to the assembly that has results if the current one has none.
  if (state.search.length && !state.rows.some(row => row.assembly === state.tab && matchRow(row, state.search))) {
    const other = CONFIG.assemblies.find(key => state.rows.some(row => row.assembly === key && matchRow(row, state.search)));
    if (other) state.tab = other;
  }
  render();
});
$('lodge-filter').addEventListener('change', event => { setLodge(event.target.value); });
$('lodge-clear').addEventListener('click', () => setLodge(''));
$('lodge-add').addEventListener('click', () => openForm(null));
function setLodge(lodge) {
  state.lodge = lodge;
  render();
  window.scrollTo({ top: 0 });
}
$('search').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.target.value = ''; state.search = []; render(); }
  if (event.key === 'Enter' && state.shown.length === 1) { event.preventDefault(); openForm(state.shown[0]); }
});
document.addEventListener('keydown', event => {
  if (event.key === '/' && !$('dialog').open && document.activeElement !== $('search')) { event.preventDefault(); $('search').focus(); }
});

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

// Lodges that have registrations in the current assembly, grouped by province,
// with how many members and people each one brings to the dinner.
function renderLodgeFilter(assemblyRows) {
  const lodges = new Map();
  for (const row of assemblyRows) {
    const key = row.lodge || '';
    const entry = lodges.get(key) || { lodge: key, province: row.province || '', members: 0, people: 0 };
    entry.members += 1;
    entry.people += 1 + (Number(row.partner) || 0);
    lodges.set(key, entry);
  }
  if (state.lodge && !lodges.has(state.lodge)) lodges.set(state.lodge, { lodge: state.lodge, province: '', members: 0, people: 0 });
  const number = label => {
    const item = CONFIG.lodges.find(lodge => lodgeLabel(lodge) === label);
    return item && item.number !== '' ? Number(item.number) : 9999;
  };
  const byProvince = new Map();
  for (const entry of [...lodges.values()].sort((a, b) => number(a.lodge) - number(b.lodge) || fold(a.lodge).localeCompare(fold(b.lodge), 'el'))) {
    const province = entry.province || 'Χωρίς Επαρχία';
    if (!byProvince.has(province)) byProvince.set(province, []);
    byProvince.get(province).push(entry);
  }
  const select = $('lodge-filter');
  const all = new Option('Όλες οι Στοές (' + lodges.size + ' με δηλώσεις)', '');
  const groups = [...byProvince.entries()].sort((a, b) => a[0].localeCompare(b[0], 'el')).map(([province, entries]) => {
    const group = document.createElement('optgroup');
    group.label = province;
    for (const entry of entries) {
      group.append(new Option((entry.lodge || '(χωρίς Στοά)') + ' — ' + entry.members + (entry.members === 1 ? ' μέλος' : ' μέλη') +
        ' · ' + entry.people + (entry.people === 1 ? ' άτομο' : ' άτομα'), entry.lodge));
    }
    return group;
  });
  select.replaceChildren(all, ...groups);
  select.value = state.lodge;
  select.classList.toggle('active', Boolean(state.lodge));
  const selected = lodges.get(state.lodge);
  $('lodge-bar').hidden = !state.lodge;
  if (state.lodge) {
    $('lodge-title').textContent = 'Στοά ' + state.lodge + ' — ' + TITLES[state.tab] + ': ' + selected.members +
      (selected.members === 1 ? ' μέλος' : ' μέλη') + ', ' + selected.people + (selected.people === 1 ? ' άτομο' : ' άτομα') + ' στο δείπνο';
  }
  $('lodge-hint').textContent = state.lodge ? 'Εμφανίζονται μόνο τα μέλη αυτής της Στοάς' : 'Επιλέξτε Στοά για να δείτε τα μέλη της στο δείπνο';
}
// The lodge name in each row is a shortcut to that lodge's list.
function lodgeButton(row, content) {
  if (!row.lodge || state.lodge === row.lodge) return content;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'lodge-link';
  button.title = 'Εμφάνιση όλων των μελών της Στοάς';
  button.append(content);
  button.addEventListener('click', () => setLodge(row.lodge));
  return button;
}

function render() {
  const tabs = $('tabs');
  tabs.replaceChildren(...CONFIG.assemblies.map(key => {
    const button = document.createElement('button');
    button.className = 'tab'; button.type = 'button'; button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(key === state.tab));
    const total = state.rows.filter(row => row.assembly === key);
    const found = state.search.length ? total.filter(row => matchRow(row, state.search)).length : null;
    button.textContent = TITLES[key] + ' (' + (found === null ? total.length : found + ' από ' + total.length) + ')';
    button.addEventListener('click', () => { state.tab = key; render(); });
    return button;
  }));

  const assemblyRows = state.rows.filter(row => row.assembly === state.tab);
  renderLodgeFilter(assemblyRows);
  const inTab = state.lodge ? assemblyRows.filter(row => row.lodge === state.lodge) : assemblyRows;
  const partners = inTab.reduce((sum, row) => sum + (Number(row.partner) || 0), 0);
  const changedCount = inTab.filter(row => row.original && Object.keys(row.original).length).length;
  const stats = [[inTab.length, 'Εγγραφές'], [partners, 'Συνοδοί'], [inTab.length + partners, 'Σύνολο ατόμων'], [changedCount, 'Με διορθώσεις']];
  $('stats').replaceChildren(...stats.map(([value, label]) => {
    const box = document.createElement('div'); box.className = 'stat';
    const strong = document.createElement('b'); strong.textContent = value;
    const span = document.createElement('span'); span.textContent = label;
    box.append(strong, span); return box;
  }), Object.assign(document.createElement('span'), { className: 'legend', innerHTML: '<b>Κόκκινα έντονα</b> = στοιχεία που διορθώθηκαν (δείτε την αρχική τιμή περνώντας το ποντίκι)' }));

  $('head').replaceChildren(...COLUMNS.map(([key, label]) => {
    const th = document.createElement('th');
    th.textContent = label + (state.sort === key ? (state.dir > 0 ? ' ▲' : ' ▼') : '');
    th.addEventListener('click', () => { state.dir = state.sort === key ? -state.dir : 1; state.sort = key; state.userSorted = true; render(); });
    return th;
  }), Object.assign(document.createElement('th'), { textContent: '' }));

  const results = new Map();
  for (const row of inTab) {
    const result = state.search.length ? matchRow(row, state.search) : { score: 0, marks: {} };
    if (result) results.set(row, result);
  }
  const visible = [...results.keys()];
  const key = state.sort;
  visible.sort((a, b) => {
    if (state.search.length && !state.userSorted) {
      const difference = results.get(b).score - results.get(a).score;
      if (difference) return difference;
      return fold(a.surname + ' ' + a.name) < fold(b.surname + ' ' + b.name) ? -1 : 1;
    }
    const x = key === 'partner' ? Number(a[key]) || 0 : key === 'surname' ? fold(a.surname + ' ' + a.name) : fold(a[key]);
    const y = key === 'partner' ? Number(b[key]) || 0 : key === 'surname' ? fold(b.surname + ' ' + b.name) : fold(b[key]);
    return (x < y ? -1 : x > y ? 1 : a.id - b.id) * state.dir;
  });

  state.shown = visible;
  $('rows').replaceChildren(...visible.map(row => {
    const tr = document.createElement('tr');
    if (visible.length === 1 && state.search.length) tr.className = 'only';
    const marks = results.get(row).marks;
    const original = row.original || {};
    // A cell (or part of it) turns red and bold when that field was corrected.
    const part = (field, text, extraFields = []) => {
      const span = document.createElement('span');
      span.append(highlighted(text ?? row[field], marks[field]));
      const changed = [field, ...extraFields].filter(name => Object.hasOwn(original, name));
      if (changed.length) {
        span.className = 'changed';
        span.title = 'Αρχικά: ' + changed.map(name => name === 'assembly' ? TITLES[original[name]] || original[name] : original[name] === '' ? '(κενό)' : original[name]).join(' - ');
      }
      return span;
    };
    const td = (...children) => { const element = document.createElement('td'); element.append(...children); return element; };
    const name = td(part('name'), ' ', part('surname'));
    if (row.source === 'admin') name.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'χειροκίνητη' }));
    if (row.updatedAt) name.append(Object.assign(document.createElement('span'), { className: 'tag', textContent: 'τροποποιήθηκε', title: formatDate(row.updatedAt) }));
    if (row.mail) name.append(Object.assign(document.createElement('span'), {
      className: row.mail.state === 'sent' ? 'tag' : 'tag changed',
      textContent: row.mail.state === 'sent' ? '📧 στάλθηκε' : '📧 ΔΕΝ στάλθηκε',
      title: 'Email επιβεβαίωσης: ' + (row.mail.state === 'sent' ? 'στάλθηκε' : 'απέτυχε, νέα προσπάθεια κάθε 10 λεπτά') + ' · προσπάθειες ' + row.mail.attempts + ' · ' + formatDate(row.mail.updated)
    }));
    if (Object.hasOwn(original, 'assembly')) name.append(Object.assign(document.createElement('span'), { className: 'tag changed', textContent: 'άλλαξε Συνέλευση', title: 'Αρχικά: ' + (TITLES[original.assembly] || original.assembly) }));
    const partners = td(part('partner', String(row.partner ?? 0)));
    partners.className = 'num';
    tr.append(cell(formatDate(row.created)), name, td(part('salutation')),
      td(part('office', [row.statusType, row.office].filter(Boolean).join(' - '), ['statusType'])), td(part('province')), td(lodgeButton(row, part('lodge'))),
      partners, td(part('meal')), td(part('mobile')), td(part('email')), td(part('notes')));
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
  $('empty').textContent = state.search.length ? 'Δεν βρέθηκε κανείς. Δοκιμάστε μόνο τα πρώτα γράμματα του επωνύμου.' : 'Δεν υπάρχουν εγγραφές.';
  $('hint').textContent = state.search.length
    ? (visible.length === 1 ? 'Βρέθηκε 1. Πατήστε Enter για επεξεργασία.' : 'Βρέθηκαν ' + visible.length + '.') + ' Esc = καθάρισμα'
    : 'Χωρίς τόνους, με ελληνικά ή greeklish, με οποιαδήποτε σειρά. Enter = επεξεργασία όταν βρεθεί ένας · Esc = καθάρισμα';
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
