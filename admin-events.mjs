import { getEvents, eventById, saveEvent, closesLineFor, isOpen, KINDS, STATUSES, AUDIENCES, DEFAULT_EXPORT_TO, eventSqlList } from './events.mjs';
import { eventWorkbook, loadRegistrations, workbookFilename, XLSX_TYPE } from './export-workbook.mjs';
import { sendEventWorkbook } from './event-mail.mjs';
import { gmailConfigured } from './gmail.mjs';

// ─── /admin/events: κατάλογος εκδηλώσεων (D1) ───────────────────────────────
// Δημιουργία / διόρθωση εκδήλωσης, προθεσμία, συνοδοί, γεύμα, σημειώσεις,
// σύνολα ανά εκδήλωση και έτος, Excel ανά εκδήλωση (λήψη ή αποστολή στο info@).

async function counts(env) {
  const { results } = await env.DB.prepare(`
    SELECT assembly, COUNT(*) AS registrations,
      COALESCE(SUM(MAX(0, CAST(COALESCE(json_extract(payload, '$.partner'), 0) AS INTEGER))), 0) AS partners,
      COALESCE(SUM(CASE WHEN json_extract(payload, '$.meal') = 'ΝΑΙ'
        THEN 1 + MAX(0, CAST(COALESCE(json_extract(payload, '$.partner'), 0) AS INTEGER)) ELSE 0 END), 0) AS mealYes,
      MAX(created) AS last
    FROM registrations WHERE assembly IN (${eventSqlList()}) GROUP BY assembly`).all();
  return Object.fromEntries(results.map(row => [row.assembly, {
    registrations: Number(row.registrations) || 0, partners: Number(row.partners) || 0,
    persons: (Number(row.registrations) || 0) + (Number(row.partners) || 0), mealYes: Number(row.mealYes) || 0, last: row.last
  }]));
}

async function readEvent(request) {
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) throw new Error('Μη έγκυρη υποβολή.');
  const text = await request.text();
  if (text.length > 8000) throw new Error('Υπερβολικά μεγάλο αίτημα.');
  const body = JSON.parse(text);
  if (!body || typeof body.event !== 'object' || !body.event) throw new Error('Μη έγκυρη εκδήλωση.');
  return body;
}

export async function eventsApi(request, env, path, json) {
  if (path === '/admin/api/events' && request.method === 'GET') {
    const stats = await counts(env);
    return json(200, {
      events: getEvents().map(event => ({ ...event, closesLine: closesLineFor(event.closes), openNow: isOpen(event), stats: stats[event.id] || null })),
      kinds: KINDS, statuses: STATUSES, audiences: AUDIENCES, defaultExportTo: DEFAULT_EXPORT_TO, emailReady: gmailConfigured(env)
    });
  }
  if (path === '/admin/api/events' && request.method === 'POST') {
    try {
      const { event } = await readEvent(request);
      return json(201, { event: await saveEvent(env, { ...event, exportSentAt: null }, { create: true }) });
    } catch (error) {
      return json(400, { error: error instanceof SyntaxError ? 'Μη έγκυρη εκδήλωση.' : error.message });
    }
  }
  const match = /^\/admin\/api\/events\/([a-z0-9-]{3,40})(\/xlsx|\/send)?$/.exec(path);
  const current = match && eventById(match[1]);
  if (!current) return json(404, { error: 'Η εκδήλωση δεν βρέθηκε.' });

  if (!match[2] && request.method === 'PUT') {
    try {
      const { event } = await readEvent(request);
      // Ο κωδικός δεν αλλάζει (με αυτόν μένουν οι εγγραφές)· αν αλλάξει η
      // προθεσμία, η αυτόματη αποστολή του Excel ξαναοπλίζεται.
      const exportSentAt = event.closes && new Date(event.closes).toISOString() !== current.closes ? null : current.exportSentAt;
      return json(200, { event: await saveEvent(env, { ...event, id: current.id, exportSentAt }) });
    } catch (error) {
      return json(400, { error: error instanceof SyntaxError || error instanceof RangeError ? 'Μη έγκυρη εκδήλωση.' : error.message });
    }
  }
  if (match[2] === '/xlsx' && request.method === 'GET') {
    const rows = await loadRegistrations(env, current.id);
    return new Response(eventWorkbook(current, rows), { headers: {
      'Content-Type': XLSX_TYPE, 'Content-Disposition': `attachment; filename="${workbookFilename(current)}"`,
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'
    } });
  }
  if (match[2] === '/send' && request.method === 'POST') {
    const result = await sendEventWorkbook(env, current, { reason: 'manual' });
    return json(result.ok ? 200 : 503, result);
  }
  return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
}

export function eventsPage(scriptNonce) {
  return `<!doctype html><html lang="el"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Εκδηλώσεις ΕΜΣΤΕ</title>
<style>
:root{--ink:#102d52;--muted:#5a6b82;--line:#d6deea;--bg:#f1f4f9;--brand:#123f78;--gold:#b8902f;--danger:#a32626;--ok:#1d6b3a}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
header{background:var(--brand);color:#fff;padding:.8rem 1rem;display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;border-bottom:3px solid var(--gold)}
header h1{font-size:1.1rem;margin:0;flex:1 1 14rem}
button,.btn{font:inherit;border-radius:.35rem;border:1px solid transparent;padding:.45rem .8rem;cursor:pointer;text-decoration:none;display:inline-block}
.primary{background:var(--brand);color:#fff}.light{background:#fff;color:var(--brand)}.ghost{background:transparent;color:#fff;border-color:#ffffff88}
.outline{background:#fff;color:var(--brand);border-color:var(--line)}
main{padding:1rem;max-width:72rem;margin:0 auto}h2.year{font-size:1.25rem;margin:1.4rem 0 .6rem;border-bottom:2px solid var(--gold);padding-bottom:.2rem}
.year-sum{color:var(--muted);font-size:.9rem;font-weight:400;margin-left:.5rem}
.card{background:#fff;border:1px solid var(--line);border-radius:.6rem;padding:.9rem 1rem;margin-bottom:.8rem;display:grid;gap:.5rem}
.card h3{margin:0;font-size:1.08rem}.meta{color:var(--muted);font-size:.9rem}
.badge{display:inline-block;font-size:.75rem;border-radius:1rem;padding:.05rem .55rem;margin-left:.4rem;vertical-align:middle;font-weight:600}
.b-open{background:#dff3e6;color:var(--ok)}.b-closed{background:#eceff3;color:#4b5563}.b-draft{background:#fff3cd;color:#7a5b00}
.nums{display:flex;flex-wrap:wrap;gap:.5rem}.num{background:#f7f9fc;border:1px solid var(--line);border-radius:.4rem;padding:.3rem .7rem;min-width:6.5rem}
.num b{display:block;font-size:1.2rem}.num span{font-size:.78rem;color:var(--muted)}
.actions{display:flex;flex-wrap:wrap;gap:.4rem}
dialog{border:0;border-radius:.6rem;padding:0;width:min(46rem,calc(100vw - 1.5rem));max-height:calc(100vh - 2rem);box-shadow:0 10px 40px #0005}
dialog::backdrop{background:#0b1d3555}
dialog form{padding:1.1rem 1.2rem;display:grid;grid-template-columns:1fr 1fr;gap:.55rem .9rem}
dialog h2{grid-column:1/-1;margin:0;font-size:1.15rem}fieldset{grid-column:1/-1;border:1px solid var(--line);border-radius:.4rem;display:grid;grid-template-columns:1fr 1fr;gap:.5rem .9rem}
legend{font-weight:600;padding:0 .3rem}
.field{display:flex;flex-direction:column;gap:.2rem;font-size:.85rem;color:var(--muted)}.full{grid-column:1/-1}
.field input,.field select,.field textarea{font:inherit;color:var(--ink);padding:.45rem .55rem;border:1px solid #b9c6d8;border-radius:.3rem;background:#fff;width:100%}
.check{display:flex;gap:.45rem;align-items:center;color:var(--ink);font-size:.92rem}
.form-actions{grid-column:1/-1;display:flex;justify-content:flex-end;gap:.5rem}
.form-error{grid-column:1/-1;color:var(--danger);font-weight:600;min-height:1.2em;margin:0}
#toast{position:fixed;left:50%;bottom:1rem;transform:translateX(-50%);background:var(--ink);color:#fff;padding:.6rem 1rem;border-radius:.4rem;opacity:0;pointer-events:none;transition:opacity .2s;max-width:calc(100vw - 2rem)}
#toast.show{opacity:1}#toast.error{background:var(--danger)}
@media (max-width:640px){dialog form,fieldset{grid-template-columns:1fr}}
</style></head><body>
<header><h1>Εκδηλώσεις ΕΜΣΤΕ</h1>
<button class="light" id="add">+ Νέα εκδήλωση</button>
<a class="btn ghost" href="/admin">Εγγραφές</a>
<form method="post" action="/admin/logout" style="margin:0"><button class="ghost">Αποσύνδεση</button></form></header>
<main><p class="meta" id="intro">Φόρτωση…</p><div id="list"></div></main>
<dialog id="dialog"><form id="form" novalidate>
<h2 id="form-title">Νέα εκδήλωση</h2>
<label class="field">Κωδικός (λατινικά, π.χ. ses2028 — δεν αλλάζει)<input name="id" required pattern="[a-z0-9-]{3,40}" maxlength="40"></label>
<label class="field">Είδος<select name="kind"></select></label>
<label class="field full">Τίτλος<input name="title" required maxlength="160"></label>
<label class="field">Σύντομος τίτλος (καρτέλα Excel)<input name="short" maxlength="31"></label>
<label class="field">Υπότιτλος φόρμας<input name="subtitle" maxlength="120" placeholder="Δήλωση Συμμετοχής"></label>
<fieldset><legend>Πότε και πού</legend>
<label class="field">Ημερομηνία<input name="date" type="date"></label>
<label class="field">Ώρα<input name="time" type="time"></label>
<label class="field">Τόπος (πόλη)<input name="place" maxlength="120"></label>
<label class="field">Διεύθυνση<input name="address" maxlength="200"></label>
<label class="field">Ένδυση<input name="dress" maxlength="120"></label>
<label class="field">Θέμα email («Επιβεβαίωση Εγγραφής … στο …»)<input name="subjectFor" maxlength="160"></label>
<label class="field full">Πληροφορίες για τους Αδελφούς<textarea name="notes" rows="2" maxlength="600"></textarea></label></fieldset>
<fieldset><legend>Δηλώσεις</legend>
<label class="field">Κατάσταση<select name="status"></select></label>
<label class="field">Προθεσμία δηλώσεων (ώρα Ελλάδος)<input name="closes" type="datetime-local"></label>
<label class="field">Ποιοι δηλώνουν<select name="audience"></select></label>
<label class="field">Ανακοίνωση για όσους δεν έχουν δικαίωμα<input name="audienceMessage" maxlength="400"></label>
<label class="check"><input type="checkbox" name="partners"> Συνοδοί</label>
<label class="field">Μέγιστος αριθμός συνοδών<input name="maxPartners" type="number" min="1" max="10" value="5"></label>
<label class="check"><input type="checkbox" name="meal"> Ερώτηση για γεύμα</label>
<label class="field">Κείμενο ερώτησης γεύματος<input name="mealLabel" maxlength="120" placeholder="Συμμετοχή στο γεύμα"></label>
<label class="check"><input type="checkbox" name="askNotes"> Πεδίο σημειώσεων</label>
<label class="field">Κείμενο πεδίου σημειώσεων<input name="notesLabel" maxlength="120"></label></fieldset>
<fieldset><legend>Αρχείο Excel</legend>
<label class="field">Παραλήπτες (με κόμμα)<input name="exportTo" maxlength="200"></label>
<label class="check"><input type="checkbox" name="exportOnClose"> Αυτόματη αποστολή μόλις λήξει η προθεσμία</label></fieldset>
<p class="form-error" id="form-error" role="alert"></p>
<div class="form-actions"><button type="button" class="outline" id="cancel">Ακύρωση</button><button class="primary" id="save">Αποθήκευση</button></div>
</form></dialog>
<div id="toast" role="status"></div>
<script nonce="${scriptNonce}">
const $ = id => document.getElementById(id);
const F = $('form').elements;
let state = { events: [], editing: null, meta: {} };
const api = async (path, options = {}) => {
  const response = await fetch('/admin/api/events' + path, { ...options, credentials: 'same-origin',
    headers: { 'X-NGLG-Admin': '1', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
  if (response.status === 401) { location.href = '/admin/events'; throw new Error('Η σύνδεση έληξε.'); }
  if (!response.ok) throw new Error((await response.json().catch(() => ({}))).error || 'Το αίτημα απέτυχε.');
  return response;
};
let toastTimer;
function toast(text, error = false) {
  const box = $('toast'); box.textContent = text; box.className = 'show' + (error ? ' error' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => box.className = '', 5000);
}
const el = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node; };
const pad = n => String(n).padStart(2, '0');
const toLocal = iso => { if (!iso) return ''; const d = new Date(iso); return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
const fillSelect = (select, map) => select.replaceChildren(...Object.entries(map).map(([value, label]) => new Option(label, value)));

async function load() {
  const data = await (await api('')).json();
  state.events = data.events; state.meta = data;
  fillSelect(F.kind, data.kinds); fillSelect(F.status, data.statuses); fillSelect(F.audience, data.audiences);
  $('intro').textContent = 'Κάθε εκδήλωση έχει δική της φόρμα (σύνδεσμος «Φόρμα»), προθεσμία και αρχείο Excel. ' +
    (data.emailReady ? 'Το Excel στέλνεται με email στους παραλήπτες κάθε εκδήλωσης (προεπιλογή ' + data.defaultExportTo + ').' : 'Το Gmail δεν έχει ρυθμιστεί: μόνο λήψη Excel.');
  render();
}

function render() {
  const years = new Map();
  for (const event of [...state.events].reverse()) {
    const year = (event.date || '').slice(0, 4) || 'Χωρίς ημερομηνία';
    if (!years.has(year)) years.set(year, []);
    years.get(year).push(event);
  }
  $('list').replaceChildren(...[...years].flatMap(([year, list]) => {
    const sum = list.reduce((a, e) => ({ r: a.r + (e.stats?.registrations || 0), p: a.p + (e.stats?.persons || 0) }), { r: 0, p: 0 });
    return [el('h2', { className: 'year' }, year, el('span', { className: 'year-sum', textContent: list.length + ' εκδηλώσεις · ' + sum.r + ' εγγραφές · ' + sum.p + ' άτομα' })), ...list.map(card)];
  }));
}

function card(event) {
  const s = event.stats || { registrations: 0, partners: 0, persons: 0, mealYes: 0 };
  const badge = event.status === 'draft' ? ['b-draft', 'Πρόχειρη'] : event.openNow ? ['b-open', 'Ανοιχτή'] : ['b-closed', 'Κλειστή'];
  const nums = [[s.registrations, 'Εγγραφές']];
  if (event.partners) nums.push([s.partners, 'Συνοδοί'], [s.persons, 'Σύνολο ατόμων']);
  if (event.meal) nums.push([s.mealYes, 'Γεύμα ΝΑΙ (άτομα)']);
  const button = (text, cls, fn) => { const b = el('button', { type: 'button', className: cls, textContent: text }); b.addEventListener('click', () => fn(b)); return b; };
  const formUrl = 'https://webappngdsib.github.io/NGLG-GALA-REGISTRATIONS/?event=' + encodeURIComponent(event.id);
  return el('section', { className: 'card' },
    el('h3', {}, event.title, el('span', { className: 'badge ' + badge[0], textContent: badge[1] })),
    el('div', { className: 'meta', textContent: [event.dateLine, event.time && 'ώρα ' + event.time, event.address || event.place, event.dress && 'Ένδυση: ' + event.dress].filter(Boolean).join(' · ') }),
    el('div', { className: 'meta', textContent: 'Κωδικός ' + event.id + ' · ' + (event.closesLine ? 'Δηλώσεις έως ' + event.closesLine : 'Χωρίς προθεσμία') +
      (event.audience === 'activeMasters' ? ' · Μόνο εν ενεργεία Σεβάσμιοι' : '') +
      (event.exportOnClose ? ' · Excel αυτόματα στο ' + event.exportTo + (event.exportSentAt ? ' (στάλθηκε)' : '') : '') }),
    el('div', { className: 'nums' }, ...nums.map(([n, label]) => el('div', { className: 'num' }, el('b', { textContent: n }), el('span', { textContent: label })))),
    el('div', { className: 'actions' },
      button('Επεξεργασία', 'outline', () => openForm(event)),
      button('⬇ Excel', 'outline', b => download(event, b)),
      button('📧 Excel στο ' + event.exportTo, 'primary', b => send(event, b)),
      el('a', { className: 'btn outline', href: formUrl, target: '_blank', rel: 'noopener', textContent: 'Φόρμα ↗' }),
      el('a', { className: 'btn outline', href: '/admin', textContent: 'Εγγραφές' })));
}

async function download(event, b) {
  b.disabled = true;
  try {
    const blob = await (await api('/' + event.id + '/xlsx')).blob();
    const a = el('a', { href: URL.createObjectURL(blob), download: 'NGLG-' + event.id + '-' + new Date().toISOString().slice(0, 10) + '.xlsx' });
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (error) { toast(error.message, true); }
  b.disabled = false;
}

async function send(event, b) {
  if (!state.meta.emailReady) { toast('Το Gmail δεν έχει ρυθμιστεί.', true); return; }
  if (!confirm('Να σταλεί τώρα το Excel της εκδήλωσης «' + event.title + '» στο ' + event.exportTo + ';')) return;
  b.disabled = true;
  try {
    const result = await (await api('/' + event.id + '/send', { method: 'POST', body: '{}' })).json();
    toast('Στάλθηκε στο ' + result.to.join(', ') + ' (' + result.count + ' εγγραφές).');
  } catch (error) { toast(error.message, true); }
  b.disabled = false;
}

function openForm(event) {
  state.editing = event ? event.id : null;
  $('form-title').textContent = event ? 'Επεξεργασία: ' + event.title : 'Νέα εκδήλωση';
  $('form-error').textContent = '';
  const e = event || { kind: 'conference', status: 'draft', audience: 'all', askNotes: true, exportOnClose: true, exportTo: state.meta.defaultExportTo, maxPartners: 5 };
  for (const name of ['id', 'kind', 'title', 'short', 'subtitle', 'date', 'time', 'place', 'address', 'dress', 'subjectFor', 'notes', 'status', 'audience', 'audienceMessage', 'mealLabel', 'notesLabel', 'exportTo']) F[name].value = e[name] ?? '';
  F.maxPartners.value = e.maxPartners || 5;
  F.closes.value = toLocal(e.closes);
  for (const name of ['partners', 'meal', 'askNotes', 'exportOnClose']) F[name].checked = Boolean(e[name]);
  F.id.readOnly = Boolean(event);
  $('dialog').showModal();
  (event ? F.title : F.id).focus();
}

$('form').addEventListener('submit', async submit => {
  submit.preventDefault();
  const event = {};
  for (const name of ['id', 'kind', 'title', 'short', 'subtitle', 'date', 'time', 'place', 'address', 'dress', 'subjectFor', 'notes', 'status', 'audience', 'audienceMessage', 'mealLabel', 'notesLabel', 'exportTo', 'maxPartners']) event[name] = F[name].value.trim();
  for (const name of ['partners', 'meal', 'askNotes', 'exportOnClose']) event[name] = F[name].checked;
  event.closes = F.closes.value ? new Date(F.closes.value).toISOString() : null;
  if (!event.id || !event.title) { $('form-error').textContent = 'Συμπληρώστε κωδικό και τίτλο.'; return; }
  $('save').disabled = true;
  try {
    await api(state.editing ? '/' + state.editing : '', { method: state.editing ? 'PUT' : 'POST', body: JSON.stringify({ event }) });
    $('dialog').close(); toast('Η εκδήλωση αποθηκεύτηκε.'); await load();
  } catch (error) { $('form-error').textContent = error.message; }
  $('save').disabled = false;
});
$('cancel').addEventListener('click', () => $('dialog').close());
$('add').addEventListener('click', () => openForm(null));
load().catch(error => { $('intro').textContent = error.message; });
</script></body></html>`;
}
