import { strToU8, zipSync } from 'fflate';
import { getEvents, eventById, eventSqlList } from './events.mjs';

// ─── Excel (.xlsx) χωρίς εξωτερικές βιβλιοθήκες πέρα από το fflate ──────────
// createWorkbook(rows)            → μία καρτέλα ανά εκδήλωση (όλες οι εγγραφές)
// eventWorkbook(event, rows)      → «Εγγραφές» + «Σύνολα» για μία εκδήλωση
// loadRegistrations(env, id?)     → εγγραφές από τη D1 (χωρίς δοκιμαστικές)
// summarize(event, rows)          → αριθμοί για /admin/events και τα email

const xml = value => String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
  .replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const signature = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relations = 'http://schemas.openxmlformats.org/package/2006/relationships';
const athens = new Intl.DateTimeFormat('el-GR', { timeZone: 'Europe/Athens', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });

const colName = index => {
  let name = '';
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + (n - 1) % 26) + name;
  return name;
};
const sheetName = (title, used) => {
  let name = String(title || 'Φύλλο').replace(/[[\]:*?/\\]/g, ' ').trim().slice(0, 31) || 'Φύλλο';
  for (let i = 2; used.has(name); i++) name = name.slice(0, 28) + ' ' + i;
  used.add(name);
  return name;
};

function sheetXml({ columns, rows, widths = [], filter = true }) {
  const all = [columns, ...rows];
  const body = all.map((row, i) => '<row r="' + (i + 1) + '">' + row.map((value, j) => {
    const ref = colName(j) + (i + 1);
    const style = i === 0 ? ' s="1"' : '';
    return typeof value === 'number' && Number.isFinite(value)
      ? '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>'
      : '<c r="' + ref + '" t="inlineStr"' + style + '><is><t xml:space="preserve">' + xml(value) + '</t></is></c>';
  }).join('') + '</row>').join('');
  const cols = columns.map((_, j) => '<col min="' + (j + 1) + '" max="' + (j + 1) + '" width="' + (widths[j] || 18) + '" customWidth="1"/>').join('');
  return signature + '<worksheet xmlns="' + spreadsheet + '"><sheetViews><sheetView workbookViewId="0">' +
    '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    '<cols>' + cols + '</cols><sheetData>' + body + '</sheetData>' +
    (filter && columns.length ? '<autoFilter ref="A1:' + colName(columns.length - 1) + (all.length) + '"/>' : '') + '</worksheet>';
}

export function buildWorkbook(sheets) {
  const used = new Set();
  const named = sheets.map(sheet => ({ ...sheet, name: sheetName(sheet.title, used) }));
  const parts = {
    '[Content_Types].xml': signature + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      named.map((_, i) => '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
        '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('') + '</Types>',
    '_rels/.rels': signature + '<Relationships xmlns="' + relations + '"><Relationship Id="rId1" Type="' + office +
      '/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': signature + '<workbook xmlns="' + spreadsheet + '" xmlns:r="' + office + '"><sheets>' +
      named.map(({ name }, i) => '<sheet name="' + xml(name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') +
      '</sheets></workbook>',
    'xl/styles.xml': signature + '<styleSheet xmlns="' + spreadsheet + '"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
      '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill>' +
      '<fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders>' +
      '<cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>',
    'xl/_rels/workbook.xml.rels': signature + '<Relationships xmlns="' + relations + '">' +
      named.map((_, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + office + '/worksheet" Target="worksheets/sheet' +
        (i + 1) + '.xml"/>').join('') +
      '<Relationship Id="rId' + (named.length + 1) + '" Type="' + office + '/styles" Target="styles.xml"/></Relationships>'
  };
  named.forEach((sheet, i) => { parts['xl/worksheets/sheet' + (i + 1) + '.xml'] = sheetXml(sheet); });
  return zipSync(Object.fromEntries(Object.entries(parts).map(([name, data]) => [name, strToU8(data)])), { level: 6 });
}

const parse = row => { try { return JSON.parse(row.payload); } catch { return {}; } };
const when = iso => { const t = Date.parse(iso || ''); return Number.isFinite(t) ? athens.format(new Date(t)).replace(',', '') : String(iso || ''); };

function registrationSheet(event, rows) {
  const columns = ['Α/Α', 'Ημερομηνία εγγραφής', 'Επώνυμο', 'Όνομα', 'Προσφώνηση', 'Κατάσταση / Αξίωμα', 'Επαρχία / Περιφέρεια', 'Στοά'];
  const widths = [6, 18, 20, 16, 15, 34, 26, 34];
  if (event?.partners !== false) { columns.push('Συνοδοί', 'Σύνολο ατόμων'); widths.push(9, 13); }
  if (event?.meal) { columns.push(event.mealLabel || 'Γεύμα'); widths.push(16); }
  columns.push('Κινητό', 'Email'); widths.push(13, 32);
  if (event?.askNotes !== false) { columns.push('Σημειώσεις'); widths.push(40); }
  columns.push('Αρ. εγγραφής', 'Πηγή'); widths.push(11, 9);
  const sorted = [...rows].sort((a, b) => String(a.created).localeCompare(String(b.created)));
  const body = sorted.map((row, i) => {
    const d = parse(row);
    const partners = Number(d.partner || 0);
    const line = [i + 1, when(row.created), d.surname, d.name, d.salutation, [d.statusType, d.office].filter(Boolean).join(' - '), d.province, d.lodge];
    if (event?.partners !== false) line.push(partners, partners + 1);
    if (event?.meal) line.push(d.meal || '');
    line.push(row.mobile, d.email);
    if (event?.askNotes !== false) line.push(d.notes || '');
    line.push(row.id, d.source === 'admin' ? 'admin' : d.source === 'import' ? 'εισαγωγή' : 'φόρμα');
    return line;
  });
  return { title: 'Εγγραφές', columns, rows: body, widths };
}

export function summarize(event, rows) {
  const out = { registrations: rows.length, partners: 0, persons: 0, mealYes: 0, mealNo: 0, provinces: new Map(), lodges: new Map() };
  for (const row of rows) {
    const d = parse(row);
    const partners = event?.partners === false ? 0 : Math.max(0, Number(d.partner || 0));
    out.partners += partners;
    out.persons += partners + 1;
    if (d.meal === 'ΝΑΙ') out.mealYes += 1 + partners;
    if (d.meal === 'ΟΧΙ') out.mealNo += 1;
    const p = d.province || '—';
    const l = d.lodge || '—';
    const pv = out.provinces.get(p) || { registrations: 0, persons: 0 };
    pv.registrations++; pv.persons += partners + 1; out.provinces.set(p, pv);
    const lv = out.lodges.get(l) || { registrations: 0, persons: 0, province: p };
    lv.registrations++; lv.persons += partners + 1; out.lodges.set(l, lv);
  }
  return out;
}

function summarySheet(event, rows) {
  const s = summarize(event, rows);
  const lines = [
    ['Εκδήλωση', event.title], ['Ημερομηνία', [event.dateLine, event.time].filter(Boolean).join(', ')],
    ['Τόπος', event.address || event.place], ['Δημιουργία αρχείου', when(new Date().toISOString())], ['', ''],
    ['Εγγραφές', s.registrations]
  ];
  if (event.partners) lines.push(['Συνοδοί', s.partners], ['Σύνολο ατόμων', s.persons]);
  if (event.meal) lines.push([(event.mealLabel || 'Γεύμα') + ': ΝΑΙ (άτομα)', s.mealYes], [(event.mealLabel || 'Γεύμα') + ': ΟΧΙ', s.mealNo]);
  lines.push(['', ''], ['Ανά Επαρχία', 'Εγγραφές / Άτομα']);
  for (const [name, v] of [...s.provinces].sort((a, b) => b[1].persons - a[1].persons)) lines.push([name, v.registrations + ' / ' + v.persons]);
  lines.push(['', ''], ['Ανά Στοά', 'Εγγραφές / Άτομα']);
  for (const [name, v] of [...s.lodges].sort((a, b) => b[1].persons - a[1].persons || a[0].localeCompare(b[0]))) lines.push([name, v.registrations + ' / ' + v.persons]);
  return { title: 'Σύνολα', columns: ['Στοιχείο', 'Τιμή'], rows: lines, widths: [46, 40], filter: false };
}

export const eventWorkbook = (event, rows) => buildWorkbook([registrationSheet(event, rows), summarySheet(event, rows)]);

export function createWorkbook(records) {
  return buildWorkbook(getEvents().map(event => ({
    ...registrationSheet(event, records.filter(row => row.assembly === event.id)), title: event.short
  })));
}

export const workbookFilename = (event, date = new Date()) =>
  'NGLG-' + (event ? event.id : 'ALL') + '-' + date.toISOString().slice(0, 10) + '.xlsx';

export async function loadRegistrations(env, eventId = null) {
  const rows = [];
  let lastId = 0;
  const filter = eventId && eventById(eventId) ? 'assembly = ?' : `assembly IN (${eventSqlList()})`;
  for (;;) {
    const statement = env.DB.prepare(`SELECT id, assembly, mobile, created, payload FROM registrations WHERE id > ? AND ${filter} ORDER BY id LIMIT 500`);
    const { results } = await (eventId ? statement.bind(lastId, eventId) : statement.bind(lastId)).all();
    rows.push(...results);
    if (results.length < 500) break;
    lastId = results.at(-1).id;
  }
  return rows;
}

function page(status, message = '') {
  return new Response(`<!doctype html><html lang="el"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Λήψη εγγραφών ΕΜΣΤΕ</title>
<style>body{font:1rem system-ui;background:#f1f4f9;color:#102d52;margin:0;padding:1.25rem}main{max-width:30rem;margin:8vh auto;background:#fff;padding:1.5rem;border-radius:.75rem}label,input,button{display:block}input,button{box-sizing:border-box;width:100%;font:inherit;padding:.7rem;margin-top:.5rem}button{color:white;background:#123f78;border:0;border-radius:.3rem}p[role]{color:#942b1f}</style>
<main><h1>Λήψη εγγραφών σε Excel</h1><p>Μία καρτέλα για κάθε εκδήλωση. Για αρχείο μίας εκδήλωσης με σύνολα: /admin/events.</p>
${message ? '<p role="alert">' + message + '</p>' : ''}
<form method="post"><label for="key">Κλειδί εξαγωγής</label><input id="key" name="key" type="password"
autocomplete="off" required maxlength="256"><button>Λήψη Excel</button></form></main></html>`, {
    status, headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'",
      'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex'
    }
  });
}

export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export async function exportRegistrations(request, env) {
  if (request.method === 'GET') return page(200);
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, POST' } });
  if (!env.EXPORT_ACCESS_KEY || env.EXPORT_ACCESS_KEY.length < 24) {
    return page(503, 'Η πρόσβαση για εξαγωγή δεν έχει ρυθμιστεί.');
  }
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(request.headers.get('Content-Type') || '') ||
      Number(request.headers.get('Content-Length')) > 4000) return page(400, 'Μη έγκυρο αίτημα.');
  const key = (await request.formData()).get('key');
  if (typeof key !== 'string' || key.length > 256) return page(400, 'Μη έγκυρο αίτημα.');
  const digest = secret => crypto.subtle.digest('SHA-256', strToU8(secret));
  const [actual, expected] = await Promise.all([digest(key), digest(env.EXPORT_ACCESS_KEY)]);
  if (!crypto.subtle.timingSafeEqual(actual, expected)) return page(403, 'Το κλειδί εξαγωγής δεν είναι σωστό.');
  try {
    return new Response(createWorkbook(await loadRegistrations(env)), { headers: {
      'Content-Type': XLSX_TYPE,
      'Content-Disposition': 'attachment; filename="NGLG-GALA-REGISTRATIONS.xlsx"',
      'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'
    } });
  } catch {
    console.error('Registration workbook export failed');
    return page(503, 'Η εξαγωγή δεν ολοκληρώθηκε. Δοκίμασε ξανά.');
  }
}
