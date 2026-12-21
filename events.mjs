import seed from './public/events.json' with { type: 'json' };

// ─── Κατάλογος εκδηλώσεων ────────────────────────────────────────────────────
// Η πηγή είναι ο πίνακας «events» της D1 (διαχείριση από /admin/events).
// Το public/events.json είναι μόνο ο αρχικός σπόρος: κάθε εκδήλωση του αρχείου
// που δεν υπάρχει ακόμη στη βάση προστίθεται αυτόματα (INSERT OR IGNORE), αλλά
// ό,τι αλλάξει από το /admin δεν αντικαθίσταται ποτέ από το αρχείο.
// Ο κωδικός (id) δεν αλλάζει ποτέ: με αυτόν μένουν οι εγγραφές (ιστορικό).

export const KINDS = Object.freeze({ dinner: 'Δείπνο', conference: 'Συνέδριο', meeting: 'Συνέλευση / Συνάντηση', other: 'Άλλη εκδήλωση' });
export const STATUSES = Object.freeze({ draft: 'Πρόχειρη (δεν φαίνεται)', open: 'Ανοιχτή για δηλώσεις', closed: 'Κλειστή' });
export const AUDIENCES = Object.freeze({ all: 'Όλοι οι Αδελφοί', activeMasters: 'Μόνο εν ενεργεία Σεβάσμιοι Στοών' });
export const DEFAULT_AUDIENCE_MESSAGE = 'Η εκδήλωση απευθύνεται στους εν ενεργεία Σεβασμίους των Στοών. Παρακαλούμε επικοινωνήστε με τον Μεγάλο Γραμματέα, Πσεβ. Αδ. Δημήτριο Σκιαδόπουλο, για διευκρινίσεις και τη διευκόλυνσή σας.';
export const DEFAULT_EXPORT_TO = 'info@nglgreece.gr';
const ID_RE = /^[a-z0-9-]{3,40}$/;
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;

const athensDateTime = new Intl.DateTimeFormat('el-GR', {
  timeZone: 'Europe/Athens', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
});
const greekDate = new Intl.DateTimeFormat('el-GR', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const capital = text => text ? text[0].toLocaleUpperCase('el') + text.slice(1) : text;
const text = (value, max = 300) => String(value ?? '').trim().slice(0, max);
const bool = value => value === true || value === 'true' || value === 'on' || value === 1 || value === '1';

// «Σάββατο 23 Ιανουαρίου 2027» από «2027-01-23».
export function dateLineFor(date) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return '';
  return capital(greekDate.format(new Date(date + 'T12:00:00Z')).replace(/,/g, ''));
}

// «Τετάρτη 20 Ιανουαρίου 2027, 22:30» (ώρα Ελλάδος) από ISO UTC.
export function closesLineFor(closes) {
  const time = Date.parse(closes || '');
  if (!Number.isFinite(time)) return '';
  const parts = Object.fromEntries(athensDateTime.formatToParts(new Date(time)).map(p => [p.type, p.value]));
  return capital(`${parts.weekday} ${parts.day} ${parts.month} ${parts.year}, ${parts.hour}:${parts.minute}`);
}

// Κανονικοποίηση: κάθε εκδήλωση έχει πάντα όλα τα πεδία, με λογικές προεπιλογές.
export function normalizeEvent(raw) {
  const id = text(raw.id, 40).toLowerCase();
  if (!ID_RE.test(id)) throw new Error('Ο κωδικός εκδήλωσης θέλει 3–40 λατινικά πεζά, αριθμούς ή «-» (π.χ. ses2027).');
  const kind = Object.hasOwn(KINDS, raw.kind) ? raw.kind : 'other';
  const title = text(raw.title, 160);
  if (!title) throw new Error('Λείπει ο τίτλος της εκδήλωσης.');
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : '';
  const status = Object.hasOwn(STATUSES, raw.status) ? raw.status : (raw.open === false ? 'closed' : raw.open === true ? 'open' : 'draft');
  const closesTime = Date.parse(raw.closes || '');
  const partners = bool(raw.partners);
  const maxPartners = partners ? Math.min(10, Math.max(1, parseInt(raw.maxPartners, 10) || 5)) : 0;
  const meal = bool(raw.meal);
  const exportTo = text(raw.exportTo, 200).split(',').map(v => v.trim()).filter(v => EMAIL_RE.test(v)).join(', ') || DEFAULT_EXPORT_TO;
  const dateLine = text(raw.dateLine, 80) || dateLineFor(date);
  return {
    id, kind, title,
    short: (text(raw.short, 31) || id.toUpperCase()).replace(/[[\]:*?/\\]/g, ' '),
    subtitle: text(raw.subtitle, 120) || (kind === 'dinner' ? 'Δήλωση Συμμετοχής στο Δείπνο' : 'Δήλωση Συμμετοχής'),
    date, dateLine,
    time: /^\d{1,2}:\d{2}$/.test(raw.time || '') ? raw.time : '',
    place: text(raw.place, 120), address: text(raw.address, 200), dress: text(raw.dress, 120), notes: text(raw.notes, 600),
    subjectFor: text(raw.subjectFor, 160) || ('την εκδήλωση «' + title + '»' + (dateLine ? ' (' + dateLine + ')' : '')),
    partners, maxPartners,
    meal, mealLabel: meal ? (text(raw.mealLabel, 120) || 'Συμμετοχή στο γεύμα') : '',
    askNotes: raw.askNotes === undefined ? true : bool(raw.askNotes),
    notesLabel: text(raw.notesLabel, 120) || 'Σημειώσεις (π.χ. διατροφικές ανάγκες, ώρα άφιξης)',
    audience: raw.audience === 'activeMasters' ? 'activeMasters' : 'all',
    audienceMessage: raw.audience === 'activeMasters' ? (text(raw.audienceMessage, 400) || DEFAULT_AUDIENCE_MESSAGE) : '',
    status,
    closes: Number.isFinite(closesTime) ? new Date(closesTime).toISOString() : null,
    exportTo, exportOnClose: raw.exportOnClose === undefined ? true : bool(raw.exportOnClose),
    exportSentAt: text(raw.exportSentAt, 40) || null
  };
}

const bySchedule = (a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.id.localeCompare(b.id);
const SEED = seed.map(normalizeEvent).sort(bySchedule);
let cache = SEED;
let ensured = false;

export const getEvents = () => cache;
export const eventIds = () => cache.map(event => event.id);
// Ασφαλές για SQL: οι κωδικοί περνούν από το ID_RE (μόνο a-z, 0-9, -).
export const eventSqlList = () => cache.map(event => `'${event.id}'`).join(', ') || "''";
export const eventById = id => cache.find(event => event.id === id) || null;
export const isClosedByTime = (event, now = Date.now()) => Boolean(event?.closes && now >= Date.parse(event.closes));
export const isOpen = (event, now = Date.now()) => Boolean(event && event.status === 'open' && !isClosedByTime(event, now));
// Ό,τι μπορεί να δει κάθε επισκέπτης της φόρμας (χωρίς email παραληπτών κ.λπ.).
export const publicEvent = event => {
  const { exportTo, exportOnClose, exportSentAt, ...rest } = event;
  return { ...rest, closesLine: closesLineFor(event.closes), open: isOpen(event) };
};

export async function ensureEventsTable(env) {
  if (ensured) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, data TEXT NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL)`).run();
  const now = new Date().toISOString();
  await env.DB.batch(SEED.map(event => env.DB.prepare(
    'INSERT OR IGNORE INTO events (id, data, created, updated) VALUES (?, ?, ?, ?)'
  ).bind(event.id, JSON.stringify(event), now, now)));
  ensured = true;
}

// Φόρτωση από τη βάση στην αρχή κάθε αιτήματος· αν η βάση δεν απαντήσει,
// μένει η τελευταία γνωστή λίστα (ή ο σπόρος), ώστε η φόρμα να μη σταματήσει.
export async function refreshEvents(env) {
  try {
    await ensureEventsTable(env);
    const { results } = await env.DB.prepare('SELECT data FROM events').all();
    const list = [];
    for (const row of results) {
      try { list.push(normalizeEvent(JSON.parse(row.data))); } catch { /* παράλειψη χαλασμένης γραμμής */ }
    }
    if (list.length) cache = list.sort(bySchedule);
  } catch {
    console.error('Events could not be loaded from D1; using the last known list');
  }
  return cache;
}

export async function saveEvent(env, raw, { create = false } = {}) {
  await ensureEventsTable(env);
  const event = normalizeEvent(raw);
  const now = new Date().toISOString();
  if (create) {
    const row = await env.DB.prepare(
      'INSERT INTO events (id, data, created, updated) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING RETURNING id'
    ).bind(event.id, JSON.stringify(event), now, now).first();
    if (!row) throw new Error('Υπάρχει ήδη εκδήλωση με κωδικό «' + event.id + '».');
  } else {
    const result = await env.DB.prepare('UPDATE events SET data = ?, updated = ? WHERE id = ?')
      .bind(JSON.stringify(event), now, event.id).run();
    if (!result.meta?.changes) throw new Error('Η εκδήλωση δεν βρέθηκε.');
  }
  await refreshEvents(env);
  return event;
}
