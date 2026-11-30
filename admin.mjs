import catalog from './public/catalog.json' with { type: 'json' };
import { EVENT_DETAILS, normalizeMobile_, normalizeRegistrationLodge } from './reports.mjs';

const path = '/admin/registrations';
const events = { dec2026: 'Δεκέμβριος 2026', may2027: 'Μάιος 2027' };
const fields = {
  assembly: 'Μεγάλη Συνέλευση', name: 'Όνομα', surname: 'Επώνυμο',
  salutation: 'Προσφώνηση', statusType: 'Κατάσταση', office: 'Αξίωμα',
  province: 'Επαρχία / Περιφέρεια', lodge: 'Στοά', partner: 'Συνοδοί στο δείπνο',
  mobile: 'Κινητό', email: 'Email'
};
const encode = value => new TextEncoder().encode(value);
const hex = buffer => Array.from(new Uint8Array(buffer), byte => byte.toString(16).padStart(2, '0')).join('');
const digest = value => crypto.subtle.digest('SHA-256', encode(value));
const equal = (left, right) => crypto.subtle.timingSafeEqual(left, right);
const escape = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const cookie = (value, age) => `__Secure-gala-admin=${value}; Path=${path}; Max-Age=${age}; Secure; HttpOnly; SameSite=Strict`;
const headers = {
  'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  'Referrer-Policy': 'same-origin', 'X-Robots-Tag': 'noindex', 'X-Content-Type-Options': 'nosniff'
};
const redirect = (location, session) => new Response(null, {
  status: 303, headers: { ...headers, Location: location, ...(session && { 'Set-Cookie': session }) }
});

async function sign(secret, expires) {
  const key = await crypto.subtle.importKey('raw', encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encode('gala-admin:' + expires)));
}

async function signedIn(request, secret) {
  const session = /(?:^|;\s*)__Secure-gala-admin=(\d{10})\.([a-f0-9]{64})(?:;|$)/.exec(request.headers.get('Cookie') || '');
  return session && Number(session[1]) > Date.now() / 1000 &&
    equal(encode(session[2]), encode(await sign(secret, session[1])));
}

function page(title, content, status = 200, member = false) {
  return new Response(`<!doctype html><html lang="el"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · ΕΜΣΤΕ</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f2f5fa;color:#142945;font:1rem/1.5 system-ui,sans-serif}
header{background:#102846;color:white;border-bottom:4px solid #c69c46}nav,main{max-width:72rem;margin:auto;padding:1.2rem clamp(1rem,4vw,2rem)}
nav,.actions{display:flex;align-items:center;justify-content:space-between;gap:1rem;flex-wrap:wrap}nav form{margin:0}
h1{font-size:clamp(1.75rem,4vw,2.5rem);line-height:1.15;margin:.5rem 0 1.25rem}a{color:#174e8a;text-underline-offset:.2em}nav a{color:white}
.card{background:white;border:1px solid #d8e1ed;border-radius:.85rem;padding:clamp(1rem,3vw,1.6rem);margin:1rem 0}
.compact{max-width:34rem}.filters,.grid{display:grid;gap:1rem;align-items:end}.filters{grid-template-columns:2fr 1fr auto}.grid{grid-template-columns:repeat(2,minmax(0,1fr))}
label{display:grid;gap:.3rem;font-weight:600}input,select,button{font:inherit;padding:.65rem .8rem;border:1px solid #a6b5c8;border-radius:.45rem;min-width:0}
button{background:#174e8a;color:white;border-color:#174e8a;font-weight:650;cursor:pointer}nav button{background:transparent;border-color:#9eb3d0}
:focus-visible{outline:3px solid #996902;outline-offset:3px}.table{overflow:auto}table{width:100%;border-collapse:collapse;text-align:left}
th,td{padding:.7rem .65rem;border-bottom:1px solid #e1e7ef;vertical-align:top}th{background:#edf3fb}td:first-child{font-weight:650}
small,.muted{color:#475c76}.notice{padding:.7rem 1rem;border-radius:.45rem;background:#e0f3e9;color:#145735}.error{background:#fcebe7;color:#872c1a}
@media(max-width:620px){.grid,.filters{grid-template-columns:1fr}}
</style></head><body><header><nav><strong>Εθνική Μεγάλη Στοά της Ελλάδος</strong>
${member ? `<form method="post" action="${path}/logout"><button>Αποσύνδεση</button></form>` : ''}
</nav></header><main><h1>${title}</h1>${content}</main></body></html>`, { status, headers });
}

function login(message = '', status = 200) {
  return page('Διαχείριση εγγραφών', `<form class="card compact" method="post" action="${path}/login">
${message && `<p class="notice error" role="alert">${message}</p>`}
<label>Κλειδί διαχείρισης<input name="key" type="password" autocomplete="current-password" required maxlength="256"></label>
<p><button>Σύνδεση</button></p></form>`, status);
}

function options(values, selected) {
  return Object.entries(values).map(([value, label]) =>
    `<option value="${escape(value)}"${value === selected ? ' selected' : ''}>${escape(label)}</option>`).join('');
}

async function list(env, url) {
  const query = (url.searchParams.get('q') || '').trim().slice(0, 150);
  const event = url.searchParams.get('event') || '';
  const selected = Object.hasOwn(events, event) ? event : '';
  const before = Number(url.searchParams.get('before')) || Number.MAX_SAFE_INTEGER;
  const term = value => '%' + value.replace(/[!%_]/g, '!$&') + '%';
  const lower = query.toLocaleLowerCase('el');
  const title = lower.replace(/(^|\s)\p{L}/gu, letter => letter.toLocaleUpperCase('el'));
  const { results } = await env.DB.prepare(`
    WITH entries AS (
      SELECT id, assembly, mobile, payload,
        coalesce(payload ->> '$.name', '') || ' ' || coalesce(payload ->> '$.surname', '') || ' ' ||
        coalesce(payload ->> '$.surname', '') || ' ' || coalesce(payload ->> '$.name', '') || ' ' || mobile || ' ' || coalesce(payload ->> '$.email', '') AS search
      FROM registrations WHERE assembly IN ('dec2026', 'may2027') AND (? = '' OR assembly = ?) AND id < ?
    )
    SELECT id, assembly, mobile, payload FROM entries
    WHERE search LIKE ? ESCAPE '!' OR search LIKE ? ESCAPE '!' OR search LIKE ? ESCAPE '!' OR search LIKE ? ESCAPE '!'
    ORDER BY id DESC LIMIT 51
  `).bind(selected, selected, before, term(query), term(query.toLocaleUpperCase('el')), term(lower), term(title)).all();
  const rows = results.slice(0, 50).map(row => {
    const data = JSON.parse(row.payload);
    return `<tr><td>${escape(data.surname)} ${escape(data.name)}</td><td>${events[row.assembly]}</td>
<td>${escape(row.mobile)}<br><small>${escape(data.email)}</small></td><td>${escape(data.partner)}</td>
<td><a href="${path}/${row.id}" aria-label="Επεξεργασία εγγραφής ${row.id}">Επεξεργασία</a></td></tr>`;
  }).join('');
  const filters = new URLSearchParams({ q: query, event: selected });
  const first = path + '?' + filters;
  filters.set('before', results[49]?.id);
  return page('Διαχείριση εγγραφών', `
<form class="card filters" action="${path}">
<label>Αναζήτηση<input name="q" value="${escape(query)}" placeholder="Όνομα, κινητό ή email" maxlength="150"></label>
<label>Μεγάλη Συνέλευση<select name="event">${options({ '': 'Όλες οι συνελεύσεις', ...events }, selected)}</select></label>
<button>Αναζήτηση</button></form>
<section class="card">${rows ? `<div class="table"><table><thead><tr><th>Ονοματεπώνυμο</th><th>Συνέλευση</th>
<th>Επικοινωνία</th><th>Συνοδοί</th><th>Ενέργεια</th></tr></thead><tbody>${rows}</tbody></table></div>`
    : '<p>Δεν βρέθηκαν εγγραφές.</p>'}
<div class="actions">${before < Number.MAX_SAFE_INTEGER ? `<a href="${escape(first)}">Πρώτη σελίδα</a>` : '<span></span>'}
${results.length > 50 ? `<a href="${path}?${escape(filters)}">Επόμενες εγγραφές</a>` : ''}</div></section>`, 200, true);
}

const record = (env, id) => env.DB.prepare(
  "SELECT id, assembly, mobile, created, payload FROM registrations WHERE id = ? AND assembly IN ('dec2026', 'may2027')"
).bind(id).first();
const version = async row => hex(await digest(JSON.stringify([row.assembly, row.mobile, row.payload])));
const values = row => ({ ...JSON.parse(row.payload), assembly: row.assembly, mobile: row.mobile });

async function editor(row, { data = values(row), saved = false, message = '', status = 200 } = {}) {
  const provinces = [...new Set(catalog.lodges.flatMap(lodge => [lodge.province, lodge.registrationProvince]).filter(Boolean))];
  const lodges = [...new Set(catalog.lodges.map(lodge => lodge.lodge === 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ'
    ? 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ έτος Ιδρ. 1818'
    : lodge.lodge + (lodge.number ? ' υπ’ αριθμ. ' + lodge.number : '')))];
  const suggestions = (name, items) => `<datalist id="${name}">${items.map(item => `<option value="${escape(item)}"></option>`).join('')}</datalist>`;
  const inputs = Object.entries(fields).map(([key, label]) => {
    const attributes = { partner: 'inputmode="numeric"', mobile: 'inputmode="tel"', email: 'inputmode="email"',
      province: 'list="provinces"', lodge: 'list="lodges"' };
    const control = key === 'assembly' ? `<select name="${key}">${options(events, data[key])}</select>`
      : `<input name="${key}" value="${escape(data[key])}" maxlength="254" ${attributes[key] || ''}>`;
    return `<label>${label}${control}</label>`;
  }).join('');
  const date = new Date(row.created);
  const created = Number.isNaN(date.valueOf()) ? row.created : new Intl.DateTimeFormat(
    'el-GR', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Athens' }).format(date);
  return page('Επεξεργασία εγγραφής', `<a href="${path}">Όλες οι εγγραφές</a>
<p class="muted">Εγγραφή #${row.id} · Καταχωρίστηκε ${escape(created)}</p>
${saved ? '<p class="notice" role="status">Οι αλλαγές αποθηκεύτηκαν.</p>' : ''}
${message ? `<p class="notice error" role="alert">${escape(message)}</p>` : ''}
<form class="card" method="post" action="${path}/${row.id}" autocomplete="off">
<input type="hidden" name="version" value="${await version(row)}">
<div class="grid">${inputs}</div>${suggestions('provinces', provinces)}${suggestions('lodges', lodges)}
<p><button>Αποθήκευση αλλαγών</button></p></form>`, status, true);
}

async function formData(request) {
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return null;
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  for await (const chunk of request.body || []) {
    bytes += chunk.byteLength;
    if (bytes > 12000) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return new URLSearchParams(text + decoder.decode());
}

async function save(env, row, form) {
  const stale = () => editor(row, { message: 'Η εγγραφή άλλαξε στο μεταξύ. Ελέγξτε τα τρέχοντα στοιχεία και δοκιμάστε ξανά.', status: 409 });
  if (form.get('version') !== await version(row)) return stale();
  const current = values(row);
  const next = { ...current };
  const changed = new Set();
  for (const key of Object.keys(fields)) {
    const value = form.get(key);
    if (value === null || value.length > 254) return editor(row, { message: 'Μη έγκυρη υποβολή.', status: 400 });
    if (value === String(current[key] ?? '')) continue;
    changed.add(key);
    next[key] = value.trim();
  }
  const invalid = message => editor(row, { data: next, message, status: 400 });
  for (const key of changed) {
    if (!next[key]) return invalid('Συμπληρώστε το πεδίο «' + fields[key] + '».');
  }
  if (!Object.hasOwn(EVENT_DETAILS, next.assembly)) return invalid('Επιλέξτε Μεγάλη Συνέλευση.');
  if (changed.has('mobile')) {
    next.mobile = normalizeMobile_(next.mobile);
    if (!/^69\d{8}$/.test(next.mobile)) return invalid('Εισαγάγετε έγκυρο ελληνικό κινητό.');
  }
  if (changed.has('email')) {
    next.email = next.email.toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.email)) return invalid('Εισαγάγετε έγκυρη διεύθυνση email.');
  }
  if (changed.has('partner')) {
    if (!/^\d+$/.test(next.partner) || !Number.isSafeInteger(Number(next.partner))) return invalid('Εισαγάγετε έγκυρο αριθμό συνοδών.');
    next.partner = Number(next.partner);
  }
  if ((changed.has('province') || changed.has('lodge')) && !normalizeRegistrationLodge(next, catalog.lodges)) {
    return invalid('Επιλέξτε στοά που αντιστοιχεί στην επαρχία ή περιφέρεια.');
  }
  if (!changed.size) return redirect(path + '/' + row.id + '?saved=1');
  const updated = await env.DB.prepare(`
    UPDATE registrations SET assembly = ?, mobile = ?, payload = ?
    WHERE id = ? AND assembly = ? AND mobile = ? AND payload = ?
      AND NOT EXISTS (SELECT 1 FROM registrations WHERE assembly = ? AND mobile = ? AND id <> ?)
    RETURNING id
  `).bind(next.assembly, next.mobile, JSON.stringify(next), row.id, row.assembly, row.mobile,
    row.payload, next.assembly, next.mobile, row.id).first();
  if (updated) return redirect(path + '/' + row.id + '?saved=1');
  const latest = await record(env, row.id);
  if (!latest) return page('Η εγγραφή δεν βρέθηκε', `<a href="${path}">Όλες οι εγγραφές</a>`, 404, true);
  if (await version(latest) !== await version(row)) return editor(latest, {
    message: 'Η εγγραφή άλλαξε στο μεταξύ. Ελέγξτε τα τρέχοντα στοιχεία και δοκιμάστε ξανά.', status: 409
  });
  return editor(row, { data: next, message: 'Υπάρχει ήδη εγγραφή με αυτό το κινητό στην ίδια συνέλευση.', status: 409 });
}

export async function registrationAdmin(request, env) {
  const url = new URL(request.url);
  const route = url.pathname.slice(path.length);
  const secret = env.REGISTRATION_ADMIN_KEY;
  if (!secret || secret.length < 32 || secret.length > 256) return login('Η πρόσβαση διαχείρισης δεν έχει ρυθμιστεί.', 503);
  try {
    if (request.method === 'POST' && request.headers.get('Origin') !== url.origin) return login('Μη έγκυρο αίτημα.', 403);
    if (request.method === 'POST' && route === '/login') {
      const key = (await formData(request))?.get('key');
      if (!key || key.length > 256 || !equal(await digest(key), await digest(secret))) return login('Το κλειδί δεν είναι σωστό.', 403);
      const expires = String(Math.floor(Date.now() / 1000) + 3600);
      return redirect(path, cookie(expires + '.' + await sign(secret, expires), 3600));
    }
    if (!await signedIn(request, secret)) return login();
    if (request.method === 'POST' && route === '/logout') return redirect(path, cookie('', 0));
    if (request.method === 'GET' && (route === '' || route === '/')) return await list(env, url);
    if (!/^\/[1-9]\d{0,14}$/.test(route)) return page('Η σελίδα δεν βρέθηκε', `<a href="${path}">Όλες οι εγγραφές</a>`, 404, true);
    const row = await record(env, Number(route.slice(1)));
    if (!row) return page('Η εγγραφή δεν βρέθηκε', `<a href="${path}">Όλες οι εγγραφές</a>`, 404, true);
    if (request.method === 'GET') return await editor(row, { saved: url.searchParams.get('saved') === '1' });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...headers, Allow: 'GET, POST' } });
    const form = await formData(request);
    return form ? await save(env, row, form) : await editor(row, { message: 'Μη έγκυρη υποβολή.', status: 400 });
  } catch {
    console.error('Registration admin request failed');
    return page('Το αίτημα δεν ολοκληρώθηκε', `<a href="${path}">Επιστροφή στις εγγραφές</a>`, 503);
  }
}
