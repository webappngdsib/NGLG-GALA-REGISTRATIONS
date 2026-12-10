import catalog from './public/catalog.json' with { type: 'json' };
import { sanitizeForm_, normalizeMobile_ } from './reports.mjs';
import { validate } from './validate.mjs';

// One-off recovery of registrations that were made on the old Google form
// (Google Sheet "DEC 2026" / "MAY 2027" tabs) and never reached D1.
// The admin pastes the sheet (or uploads it as CSV) on /admin/import. The page
// first previews every row against D1 and only inserts the rows the admin
// ticks. No confirmation email is sent: these Brothers already received one.

const ASSEMBLIES = ['dec2026', 'may2027'];
const MAX_ROWS = 1000;
const FIELDS = ['created', 'name', 'surname', 'salutation', 'office', 'province', 'lodge', 'partner', 'mobile', 'email'];

const fold = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLocaleUpperCase('el').replace(/[^A-ZΑ-Ω0-9]+/g, ' ').trim();
const nameKey = data => fold(data.surname) + '|' + fold(data.name);
const lodgeLabel = lodge => lodge.lodge === 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ'
  ? 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ έτος Ιδρ. 1818'
  : lodge.lodge + (lodge.number ? ' υπ’ αριθμ. ' + lodge.number : '');

// Old sheet labels differ slightly (Greek/Latin look-alike letters, spacing),
// so find the catalog lodge by number first and by folded name otherwise.
function catalogLodge(text) {
  const number = /αριθμ\.?\s*(\d+)/i.exec(text)?.[1];
  const byNumber = number && catalog.lodges.filter(lodge => lodge.number === number && lodge.lodge !== 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ');
  if (byNumber?.length === 1) return byNumber[0];
  const folded = fold(String(text).replace(/\s+(υπ|έτος).*$/i, ''));
  return catalog.lodges.find(lodge => fold(lodge.lodge) === folded) || null;
}

// "25/08/2026 02:38:44" in Athens time -> ISO timestamp (UTC).
const athensHour = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Athens', hour: '2-digit', hourCycle: 'h23' });
function createdIso(text) {
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/.exec(String(text || '').trim());
  if (!match) return null;
  const [, d, m, y, h = '0', mi = '0', s = '0'] = match;
  const local = Date.UTC(+y, +m - 1, +d, +h, +mi, +s);
  for (const offset of [2, 3]) {
    const time = local - offset * 3600e3;
    if (Number(athensHour.format(time)) === Number(h)) return new Date(time).toISOString();
  }
  return new Date(local - 2 * 3600e3).toISOString();
}

function convert(raw, assembly) {
  const text = {};
  for (const field of FIELDS) text[field] = String(raw?.[field] ?? '').replace(/\s+/g, ' ').trim().slice(0, 254);
  const [statusPart, ...rest] = text.office.split(' - ');
  const form = {
    assembly,
    name: text.name, surname: text.surname, salutation: text.salutation,
    statusType: rest.length ? statusPart.trim() : (fold(text.office) === 'ΟΥΔΕΝ' ? 'ΟΥΔΕΝ' : 'ΕΝ ΕΝΕΡΓΕΙΑ'),
    office: rest.length ? rest.join(' - ').trim() : text.office,
    province: text.province, lodge: text.lodge,
    partner: /^\d{1,2}$/.test(text.partner) ? text.partner : '0',
    mobile: text.mobile, email: text.email
  };
  const lodge = catalogLodge(text.lodge);
  if (lodge) {
    form.lodge = lodgeLabel(lodge);
    form.province = lodge.registrationProvince || lodge.province;
  }
  let data, warning = '';
  try {
    data = validate(form);
  } catch (error) {
    data = sanitizeForm_(form);
    warning = error.message;
  }
  return { data, warning, created: createdIso(text.created) };
}

async function existingRows(env, assembly) {
  const rows = [];
  let lastId = 0;
  for (;;) {
    const { results } = await env.DB.prepare(
      'SELECT id, mobile, payload FROM registrations WHERE id > ? AND assembly = ? ORDER BY id LIMIT 500'
    ).bind(lastId, assembly).all();
    for (const row of results) {
      let data = {};
      try { data = JSON.parse(row.payload); } catch { /* name unknown */ }
      rows.push({ id: row.id, mobile: row.mobile, name: data.name, surname: data.surname, lodge: data.lodge });
    }
    if (results.length < 500) return rows;
    lastId = results.at(-1).id;
  }
}

export async function importOldForm(request, env, json) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return json(400, { error: 'Μη έγκυρη υποβολή.' });
  const text = await request.text();
  if (text.length > 600000) return json(413, { error: 'Το αρχείο είναι πολύ μεγάλο.' });
  let body;
  try { body = JSON.parse(text); } catch { return json(400, { error: 'Μη έγκυρη υποβολή.' }); }
  const assembly = body?.assembly;
  if (!ASSEMBLIES.includes(assembly) || !Array.isArray(body.rows) || !body.rows.length || body.rows.length > MAX_ROWS) {
    return json(400, { error: 'Δεν βρέθηκαν γραμμές για εισαγωγή.' });
  }

  const existing = await existingRows(env, assembly);
  const byMobile = new Map(existing.map(row => [row.mobile, row]));
  const byName = new Map(existing.map(row => [nameKey(row), row]));
  const seen = new Set();
  const preview = body.rows.map((raw, index) => {
    const { data, warning, created } = convert(raw, assembly);
    const item = { index, name: data.name, surname: data.surname, lodge: data.lodge, partner: data.partner, mobile: data.mobile, email: data.email, warning };
    if (!data.name || !data.surname || !/^69\d{8}$/.test(data.mobile)) return { ...item, status: 'invalid', note: 'Λείπει όνομα ή έγκυρο κινητό.' };
    if (seen.has(data.mobile)) return { ...item, status: 'repeat', note: 'Ίδιο κινητό εμφανίζεται ξανά πιο πάνω στο φύλλο.' };
    seen.add(data.mobile);
    const sameMobile = byMobile.get(data.mobile);
    if (sameMobile) return { ...item, status: 'exists', note: 'Υπάρχει ήδη (' + [sameMobile.surname, sameMobile.name].filter(Boolean).join(' ') + ').' };
    const sameName = byName.get(nameKey(data));
    if (sameName) return { ...item, status: 'name', note: 'Υπάρχει ήδη με άλλο κινητό (' + sameName.mobile + ').' };
    return { ...item, status: 'new', created, data };
  });

  if (body.commit !== true) {
    return json(200, { preview: preview.map(({ data, created, ...item }) => item) });
  }

  const wanted = new Set(Array.isArray(body.selected) ? body.selected.filter(Number.isInteger) : []);
  const chosen = preview.filter(item => wanted.has(item.index) && (item.status === 'new' || item.status === 'name'));
  if (!chosen.length) return json(400, { error: 'Δεν επιλέχθηκε καμία εγγραφή.' });
  const now = new Date().toISOString();
  const statement = env.DB.prepare(`
    INSERT INTO registrations (assembly, mobile, created, payload) VALUES (?, ?, ?, ?)
    ON CONFLICT (assembly, mobile) DO NOTHING
  `);
  const statements = chosen.map(item => {
    const { data } = item.data ? item : { data: convert(body.rows[item.index], assembly).data };
    const created = item.created || convert(body.rows[item.index], assembly).created || now;
    return statement.bind(assembly, data.mobile, created, JSON.stringify({ ...data, source: 'old-form', importedAt: now }));
  });
  const results = await env.DB.batch(statements);
  const inserted = results.reduce((total, result) => total + (result.meta?.changes || 0), 0);
  return json(200, { inserted, skipped: chosen.length - inserted });
}

export function importPage(scriptNonce) {
  return `<!doctype html><html lang="el"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Εισαγωγή από παλιά φόρμα</title>
<style>
:root{--ink:#061a35;--blue:#123f78;--gold:#d0aa4f;--paper:#fbf8f0;--line:#e4d6b0;--ok:#1d6b3a;--warn:#9a5b00;--bad:#a32626}
*{box-sizing:border-box}body{margin:0;background:var(--paper);color:var(--ink);font:15px/1.45 system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif}
header{background:var(--blue);color:#fff;padding:14px 16px;border-bottom:4px solid var(--gold);display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap}
header h1{margin:0;font-size:19px}main{max-width:1100px;margin:0 auto;padding:16px}
a.btn,button{font:inherit;border-radius:8px;border:1px solid var(--blue);background:var(--blue);color:#fff;padding:9px 14px;cursor:pointer;text-decoration:none;display:inline-block}
a.btn.ghost{background:transparent;border-color:#fff;color:#fff}button.ghost{background:#fff;color:var(--blue)}
button:disabled{opacity:.5;cursor:default}
.card{background:#fff;border:1px solid var(--line);border-radius:12px;padding:16px;margin-bottom:16px}
ol{margin:6px 0 12px;padding-left:20px}textarea{width:100%;min-height:150px;font:13px ui-monospace,monospace;border:1px solid var(--line);border-radius:8px;padding:8px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:10px}select{font:inherit;padding:8px;border-radius:8px;border:1px solid var(--line)}
.summary{display:flex;gap:8px;flex-wrap:wrap;margin:8px 0 12px}.chip{border-radius:999px;padding:4px 10px;font-weight:600;font-size:13px;border:1px solid}
.new{color:var(--ok);border-color:var(--ok);background:#ecf7ef}.name{color:var(--warn);border-color:var(--warn);background:#fff6e5}
.exists{color:#555;border-color:#bbb;background:#f3f3f3}.invalid,.repeat{color:var(--bad);border-color:var(--bad);background:#fdeeee}
.table{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:7px 8px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#f5ecd5;position:sticky;top:0}td.note{font-size:13px;color:#444}.warn{display:block;color:var(--warn);font-size:12px}
.msg{padding:12px;border-radius:8px;margin-top:10px}.msg.ok{background:#ecf7ef;color:var(--ok)}.msg.err{background:#fdeeee;color:var(--bad)}
[hidden]{display:none!important}
</style></head><body>
<header><h1>Εισαγωγή εγγραφών από την παλιά φόρμα</h1><a class="btn ghost" href="/admin">← Πίσω στη διαχείριση</a></header>
<main>
<section class="card">
<strong>Πώς γίνεται</strong>
<ol>
<li>Ανοίξτε το Google Sheet της παλιάς φόρμας, καρτέλα <b>DEC 2026</b> (ή <b>MAY 2027</b>).</li>
<li>Πατήστε Ctrl+A και Ctrl+C (σε Mac: ⌘A και ⌘C) για να αντιγράψετε όλο το φύλλο μαζί με τους τίτλους.</li>
<li>Επικολλήστε εδώ (Ctrl+V) ή επιλέξτε αρχείο CSV, διαλέξτε Συνέλευση και πατήστε «Έλεγχος».</li>
</ol>
<textarea id="paste" placeholder="Επικολλήστε εδώ το φύλλο…"></textarea>
<div class="row">
<label>Ή αρχείο CSV: <input type="file" id="file" accept=".csv,.tsv,.txt,text/csv"></label>
<select id="assembly"><option value="dec2026">Δείπνο 19 Δεκ 2026</option><option value="may2027">Δείπνο 15 Μαΐου 2027</option></select>
<button id="check">Έλεγχος</button>
</div>
<div id="message"></div>
</section>
<section class="card" id="results" hidden>
<div class="summary" id="summary"></div>
<p>Είναι τσεκαρισμένες όσες <b>λείπουν</b> από τη βάση. Οι πορτοκαλί υπάρχουν ήδη με το ίδιο όνομα αλλά άλλο κινητό, γι' αυτό δεν είναι τσεκαρισμένες. Τσεκάρετέ τις μόνο αν πρόκειται για διαφορετικό πρόσωπο. <b>Δεν θα σταλεί email</b> στους Αδελφούς.</p>
<div class="row"><button id="import" disabled>Εισαγωγή επιλεγμένων</button><button class="ghost" id="onlyMissing">Εμφάνιση μόνο όσων λείπουν</button></div>
<div class="table"><table><thead><tr><th></th><th>Κατάσταση</th><th>Ονοματεπώνυμο</th><th>Στοά</th><th>Συν.</th><th>Κινητό</th><th>Σημείωση</th></tr></thead><tbody id="tbody"></tbody></table></div>
</section>
</main>
<script nonce="${scriptNonce}">
const $ = id => document.getElementById(id);
const LABELS = { new: 'Λείπει', name: 'Ίδιο όνομα', exists: 'Υπάρχει', invalid: 'Ελλιπής', repeat: 'Διπλή γραμμή' };
const HEADERS = { created: ['register day','timestamp','ημερομηνία'], name: ['name','όνομα'], surname: ['surname','επώνυμο'],
  salutation: ['salutation','προσφώνηση'], office: ['office','αξίωμα'], province: ['province','επαρχία'], lodge: ['lodge','στοά'],
  partner: ['partner','partners','συνοδοί'], mobile: ['mobile','κινητό'], email: ['email','e-mail'] };
const ORDER = ['created','name','surname','salutation','office','province','lodge','partner','mobile','email'];
let rows = [], preview = [], onlyMissing = false;

function parse(text) {
  const delimiter = text.split('\\n', 1)[0].includes('\\t') ? '\\t' : ',';
  const out = []; let row = [], field = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false; else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === delimiter) { row.push(field); field = ''; }
    else if (c === '\\n' || c === '\\r') { if (c === '\\r' && text[i + 1] === '\\n') i++; row.push(field); out.push(row); row = []; field = ''; }
    else field += c;
  }
  if (field || row.length) { row.push(field); out.push(row); }
  return out.filter(r => r.some(v => v.trim()));
}

function toRows(table) {
  if (!table.length) return [];
  const head = table[0].map(v => v.trim().toLowerCase());
  const index = {};
  for (const [key, names] of Object.entries(HEADERS)) {
    const at = head.findIndex(h => names.includes(h));
    if (at >= 0) index[key] = at;
  }
  const hasHeader = index.name !== undefined && index.mobile !== undefined;
  if (!hasHeader) ORDER.forEach((key, i) => { index[key] = i; });
  return table.slice(hasHeader ? 1 : 0).map(r => Object.fromEntries(ORDER.map(key => [key, (r[index[key]] ?? '').trim()])))
    .filter(r => r.name || r.surname || r.mobile);
}

function show(text, ok) { $('message').innerHTML = ''; if (!text) return; const d = document.createElement('div'); d.className = 'msg ' + (ok ? 'ok' : 'err'); d.textContent = text; $('message').append(d); }

async function call(body) {
  const response = await fetch('/admin/api/import', { method: 'POST', credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-NGLG-Admin': '1' }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { location.href = '/admin'; throw new Error('Η σύνδεση έληξε.'); }
  if (!response.ok) throw new Error(data.error || 'Το αίτημα απέτυχε.');
  return data;
}

function render() {
  const counts = {};
  preview.forEach(p => { counts[p.status] = (counts[p.status] || 0) + 1; });
  $('summary').innerHTML = '';
  for (const key of ['new','name','exists','repeat','invalid']) if (counts[key]) {
    const s = document.createElement('span'); s.className = 'chip ' + key; s.textContent = LABELS[key] + ': ' + counts[key]; $('summary').append(s);
  }
  const tbody = $('tbody'); tbody.innerHTML = '';
  for (const p of preview) {
    if (onlyMissing && p.status !== 'new' && p.status !== 'name') continue;
    const tr = document.createElement('tr');
    const box = document.createElement('input'); box.type = 'checkbox'; box.checked = !!p.checked;
    box.disabled = !(p.status === 'new' || p.status === 'name');
    box.addEventListener('change', () => { p.checked = box.checked; updateButton(); });
    const cells = [box, null, p.surname + ' ' + p.name, p.lodge, String(p.partner ?? ''), p.mobile, p.note || ''];
    cells.forEach((value, i) => {
      const td = document.createElement('td');
      if (i === 0) td.append(value);
      else if (i === 1) { const s = document.createElement('span'); s.className = 'chip ' + p.status; s.textContent = LABELS[p.status]; td.append(s); }
      else { td.textContent = value; if (i === 6) { td.className = 'note'; if (p.warning) { const w = document.createElement('span'); w.className = 'warn'; w.textContent = 'Προσοχή: ' + p.warning; td.append(w); } } }
      tr.append(td);
    });
    tbody.append(tr);
  }
  updateButton();
  $('results').hidden = false;
}

function updateButton() {
  const n = preview.filter(p => p.checked).length;
  $('import').disabled = !n; $('import').textContent = 'Εισαγωγή επιλεγμένων (' + n + ')';
}

$('file').addEventListener('change', async () => { const f = $('file').files[0]; if (f) $('paste').value = await f.text(); });
$('onlyMissing').addEventListener('click', () => { onlyMissing = !onlyMissing; $('onlyMissing').textContent = onlyMissing ? 'Εμφάνιση όλων' : 'Εμφάνιση μόνο όσων λείπουν'; render(); });
$('check').addEventListener('click', async () => {
  show('');
  rows = toRows(parse($('paste').value));
  if (!rows.length) return show('Δεν βρέθηκαν γραμμές. Επικολλήστε το φύλλο μαζί με τους τίτλους.', false);
  $('check').disabled = true;
  try {
    preview = (await call({ assembly: $('assembly').value, rows })).preview.map(p => ({ ...p, checked: p.status === 'new' }));
    render();
    show('Ελέγχθηκαν ' + rows.length + ' γραμμές.', true);
  } catch (error) { show(error.message, false); }
  $('check').disabled = false;
});
$('import').addEventListener('click', async () => {
  const selected = preview.filter(p => p.checked).map(p => p.index);
  if (!confirm('Να περάσουν ' + selected.length + ' εγγραφές στη βάση; Δεν θα σταλεί email.')) return;
  $('import').disabled = true;
  try {
    const result = await call({ assembly: $('assembly').value, rows, commit: true, selected });
    show('Μπήκαν στη βάση ' + result.inserted + ' εγγραφές' + (result.skipped ? ' (' + result.skipped + ' υπήρχαν ήδη)' : '') + '.', true);
    preview = (await call({ assembly: $('assembly').value, rows })).preview.map(p => ({ ...p, checked: false }));
    render();
  } catch (error) { show(error.message, false); updateButton(); }
});
</script></body></html>`;
}
