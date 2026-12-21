import catalog from './public/catalog.json' with { type: 'json' };

// Printable report of one province's dinner registrations: province total,
// a subtotal per lodge and every Brother with the people he brings.

import { getEvents } from './events.mjs';

const PROVINCES = [
  ['ΙΟΝΙΩΝ ΝΗΣΩΝ', 'Ιονίων Νήσων'], ['ΑΘΗΝΩΝ', 'Αθηνών'], ['ΠΕΙΡΑΙΩΣ & ΑΙΓΑΙΟΥ', 'Πειραιώς & Αιγαίου'],
  ['ΔΥΤΙΚΗΣ ΕΛΛΑΔΟΣ', 'Δυτικής Ελλάδος'], ['ΚΕΝΤΡΙΚΗΣ & ΒΟΡΕΙΟΥ ΕΛΛΑΔΟΣ', 'Κεντρικής & Βορείου Ελλάδος'],
  ['ΚΥΠΡΟΥ', 'Περιφέρεια Κύπρου'], ['ΣΤΟΑ ΚΕΝΤΡΟΥ', 'Στοά Κέντρου']
];

const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

const lodgeLabel = item => item.lodge === 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ' ? 'ΦΟΙΝΙΞ ΚΕΡΚΥΡΑΣ έτος Ιδρ. 1818'
  : item.lodge + (item.number !== '' && item.number != null ? ' υπ’ αριθμ. ' + item.number : '');

const fold = value => String(value ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLocaleUpperCase('el').trim();

// Lodges that belong to a province in the catalogue, in lodge-number order.
function catalogLodges(province) {
  return catalog.lodges
    .filter(item => fold(item.province) === fold(province) || fold(item.registrationProvince) === fold(province))
    .map(item => ({ label: lodgeLabel(item), number: item.number === '' ? 9999 : Number(item.number) }));
}

const plural = (count, one, many) => count + ' ' + (count === 1 ? one : many);

export async function provinceReport(env, url, scriptNonce) {
  const TITLES = Object.fromEntries(getEvents().map(event => [event.id, event.title]));
  const province = PROVINCES.some(([key]) => key === url.searchParams.get('province')) ? url.searchParams.get('province') : 'ΙΟΝΙΩΝ ΝΗΣΩΝ';
  const assembly = Object.hasOwn(TITLES, url.searchParams.get('assembly')) ? url.searchParams.get('assembly') : (Object.keys(TITLES).at(-1) || 'dec2026');
  const provinceName = PROVINCES.find(([key]) => key === province)[1];
  const known = catalogLodges(province);
  const knownLabels = new Set(known.map(item => item.label));

  const rows = [];
  let lastId = 0;
  for (;;) {
    const { results } = await env.DB.prepare(
      'SELECT id, payload FROM registrations WHERE id > ? AND assembly = ? ORDER BY id LIMIT 500'
    ).bind(lastId, assembly).all();
    for (const row of results) {
      let data;
      try { data = JSON.parse(row.payload); } catch { continue; }
      // A registration belongs here by its province, or by a lodge of this province.
      if (fold(data.province) === fold(province) || knownLabels.has(data.lodge)) rows.push(data);
    }
    if (results.length < 500) break;
    lastId = results.at(-1).id;
  }

  const lodges = new Map();
  for (const data of rows) {
    const key = data.lodge || '(χωρίς Στοά)';
    if (!lodges.has(key)) lodges.set(key, []);
    lodges.get(key).push(data);
  }
  const order = label => known.find(item => item.label === label)?.number ?? 10000;
  const sortedLodges = [...lodges.entries()].sort((a, b) => order(a[0]) - order(b[0]) || a[0].localeCompare(b[0], 'el'));
  const people = list => list.reduce((sum, data) => sum + 1 + (Number(data.partner) || 0), 0);
  const partners = list => list.reduce((sum, data) => sum + (Number(data.partner) || 0), 0);

  const totalBrothers = rows.length;
  const totalPartners = partners(rows);
  const totalPeople = people(rows);
  const generated = new Intl.DateTimeFormat('el-GR', { timeZone: 'Europe/Athens', dateStyle: 'full', timeStyle: 'short' }).format(new Date());

  const summaryRows = sortedLodges.map(([lodge, list]) =>
    `<tr><td>${escapeHtml(lodge)}</td><td class="num">${list.length}</td><td class="num">${partners(list)}</td><td class="num strong">${people(list)}</td></tr>`
  ).join('');

  const lodgeSections = sortedLodges.map(([lodge, list]) => {
    const members = list.slice().sort((a, b) => fold(a.surname + ' ' + a.name).localeCompare(fold(b.surname + ' ' + b.name), 'el'));
    const body = members.map((data, index) => {
      const partner = Number(data.partner) || 0;
      const office = [data.statusType, data.office].filter(value => value && value !== 'ΟΥΔΕΝ').join(' - ');
      return `<tr><td class="num">${index + 1}</td><td><strong>${escapeHtml(data.surname)}</strong> ${escapeHtml(data.name)}</td>` +
        `<td>${escapeHtml(data.salutation)}</td><td>${escapeHtml(office || '—')}</td>` +
        `<td class="num">${partner}</td><td class="num strong">${1 + partner}</td></tr>`;
    }).join('');
    return `<section class="lodge"><header><h3>${escapeHtml(lodge)}</h3>
<p class="lodge-total">${plural(list.length, 'Αδελφός', 'Αδελφοί')} · ${plural(partners(list), 'συνοδός', 'συνοδοί')} · <b>${plural(people(list), 'άτομο', 'άτομα')}</b></p></header>
<table><thead><tr><th class="num">#</th><th>Ονοματεπώνυμο</th><th>Προσφώνηση</th><th>Αξίωμα</th><th class="num">Συνοδοί</th><th class="num">Σύνολο ατόμων</th></tr></thead>
<tbody>${body}</tbody>
<tfoot><tr><td></td><td colspan="3">Σύνολο Στοάς</td><td class="num">${partners(list)}</td><td class="num strong">${people(list)}</td></tr></tfoot></table></section>`;
  }).join('');

  const missing = known.filter(item => !lodges.has(item.label));
  const provinceOptions = PROVINCES.map(([key, name]) => `<option value="${escapeHtml(key)}"${key === province ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('');
  const assemblyOptions = Object.entries(TITLES).map(([key, name]) => `<option value="${key}"${key === assembly ? ' selected' : ''}>${escapeHtml(name)}</option>`).join('');

  return `<!doctype html><html lang="el"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Επαρχία ${escapeHtml(provinceName)} — Συμμετοχές δείπνου</title>
<style>
:root{--ink:#102d52;--muted:#5a6b82;--line:#d6deea;--bg:#f1f4f9;--brand:#123f78;--gold:#b8902f;--goldbg:#f7efd9}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 system-ui,-apple-system,"Segoe UI",sans-serif;background:var(--bg);color:var(--ink)}
.bar{background:var(--brand);color:#fff;padding:.7rem 1rem;display:flex;flex-wrap:wrap;gap:.6rem;align-items:center;border-bottom:3px solid var(--gold)}
.bar a,.bar button{font:inherit;color:#fff;background:transparent;border:1px solid #ffffff88;border-radius:.35rem;padding:.4rem .8rem;text-decoration:none;cursor:pointer}
.bar form{display:flex;flex-wrap:wrap;gap:.5rem;margin:0;flex:1 1 20rem}
.bar select{font:inherit;padding:.4rem .5rem;border-radius:.35rem;border:0;max-width:100%}
main{max-width:60rem;margin:0 auto;padding:1rem}
.title{text-align:center;margin:.5rem 0 1rem}.title h1{margin:0;font-size:1.5rem}.title h2{margin:.2rem 0 0;font-size:1.05rem;font-weight:600;color:var(--muted)}
.title p{margin:.3rem 0 0;color:var(--muted);font-size:.85rem}
.totals{display:grid;grid-template-columns:repeat(4,1fr);gap:.6rem;margin-bottom:1rem}
.total{background:#fff;border:1px solid var(--line);border-radius:.6rem;padding:.7rem;text-align:center}
.total b{display:block;font-size:1.9rem;line-height:1.1}.total span{color:var(--muted);font-size:.85rem}
.total.main{background:var(--brand);color:#fff;border-color:var(--brand)}.total.main span{color:#dbe5f3}
h2.section{font-size:1.1rem;margin:1.4rem 0 .5rem;border-bottom:2px solid var(--gold);padding-bottom:.2rem}
table{width:100%;border-collapse:collapse;background:#fff}
th,td{padding:.4rem .55rem;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
th{background:#f7f9fc;color:var(--muted);font-size:.8rem}
.num{text-align:right;white-space:nowrap}.strong{font-weight:700}
tfoot td{background:var(--goldbg);font-weight:700;border-top:2px solid var(--gold)}
.summary{border:1px solid var(--line);border-radius:.5rem;overflow:hidden}
.lodge{margin:1rem 0;border:1px solid var(--line);border-radius:.5rem;overflow:hidden;background:#fff;break-inside:avoid}
.lodge header{display:flex;flex-wrap:wrap;justify-content:space-between;gap:.3rem 1rem;align-items:baseline;padding:.6rem .8rem;background:var(--goldbg);border-bottom:1px solid #ead8a4}
.lodge h3{margin:0;font-size:1.05rem}.lodge-total{margin:0;color:var(--ink)}
.missing{color:var(--muted);font-size:.9rem}
.empty{background:#fff;border:1px solid var(--line);border-radius:.5rem;padding:2rem;text-align:center;color:var(--muted)}
.wrap{overflow-x:auto}
@media(max-width:640px){.totals{grid-template-columns:repeat(2,1fr)}th:nth-child(3),td:nth-child(3){display:none}}
@media print{.bar{display:none}body{background:#fff;font-size:12px}main{max-width:none;padding:0}.total.main{color:#000;background:#fff;border:2px solid #000}.total.main span{color:#000}
  .lodge{border-color:#999}th{color:#000}}
</style></head><body>
<div class="bar"><a href="/admin">← Διαχείριση</a>
<form method="get" action="/admin/report"><select name="province" aria-label="Επαρχία">${provinceOptions}</select>
<select name="assembly" aria-label="Συνέλευση">${assemblyOptions}</select><button>Εμφάνιση</button></form>
<button type="button" id="print">Εκτύπωση / PDF</button></div>
<main>
<div class="title"><h1>Επαρχία ${escapeHtml(provinceName)}</h1><h2>Συμμετοχές · ${escapeHtml(TITLES[assembly])}</h2>
<p>Κατάσταση στις ${escapeHtml(generated)}</p></div>
<div class="totals">
<div class="total main"><b>${totalPeople}</b><span>Σύνολο ατόμων Επαρχίας</span></div>
<div class="total"><b>${totalBrothers}</b><span>Αδελφοί</span></div>
<div class="total"><b>${totalPartners}</b><span>Συνοδοί</span></div>
<div class="total"><b>${sortedLodges.length}</b><span>Στοές με δηλώσεις</span></div>
</div>
${rows.length ? `<h2 class="section">Σύνολα ανά Στοά</h2>
<div class="wrap summary"><table><thead><tr><th>Στοά</th><th class="num">Αδελφοί</th><th class="num">Συνοδοί</th><th class="num">Σύνολο ατόμων</th></tr></thead>
<tbody>${summaryRows}</tbody>
<tfoot><tr><td>Σύνολο Επαρχίας</td><td class="num">${totalBrothers}</td><td class="num">${totalPartners}</td><td class="num">${totalPeople}</td></tr></tfoot></table></div>
<h2 class="section">Αδελφοί ανά Στοά</h2>
<div class="wrap">${lodgeSections}</div>` : '<p class="empty">Δεν υπάρχουν ακόμη δηλώσεις από αυτή την Επαρχία.</p>'}
${missing.length ? `<p class="missing"><b>Στοές της Επαρχίας χωρίς δηλώσεις:</b> ${missing.map(item => escapeHtml(item.label)).join(' · ')}</p>` : ''}
</main>
<script nonce="${scriptNonce}">document.getElementById('print').addEventListener('click', () => window.print());</script>
</body></html>`;
}
