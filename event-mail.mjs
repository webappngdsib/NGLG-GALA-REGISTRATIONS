import { getEvents, eventById, saveEvent, closesLineFor, isClosedByTime } from './events.mjs';
import { eventWorkbook, loadRegistrations, summarize, workbookFilename, XLSX_TYPE } from './export-workbook.mjs';
import { gmailConfigured, sendGmail } from './gmail.mjs';

// ─── Αποστολή του Excel μίας εκδήλωσης στο info@ (ή στο exportTo της) ───────
// • Από το /admin/events («📧 Excel στο info@») όποτε το ζητήσει η Γραμματεία.
// • Αυτόματα, μία φορά, μόλις περάσει η προθεσμία δηλώσεων (exportOnClose).
//   Μόνο για προθεσμίες μετά την ενεργοποίηση της λειτουργίας, ώστε να μη
//   σταλούν αναδρομικά αρχεία για παλιές εκδηλώσεις.
const AUTO_EXPORT_SINCE = Date.parse('2026-12-22T00:00:00Z');
const esc = value => String(value ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const recipients = event => event.exportTo.split(',').map(v => v.trim()).filter(Boolean);

function mailFor(event, rows, reason) {
  const s = summarize(event, rows);
  const line = (label, value) => `<tr><th style="text-align:left;padding:6px 12px;border-bottom:1px solid #dde3ec;color:#4a5a70;font-weight:600">${esc(label)}</th><td style="padding:6px 12px;border-bottom:1px solid #dde3ec">${esc(value)}</td></tr>`;
  const rowsHtml = [
    line('Εκδήλωση', event.title),
    line('Ημερομηνία', [event.dateLine, event.time].filter(Boolean).join(', ώρα ')),
    line('Τόπος', event.address || event.place),
    event.closes ? line('Προθεσμία δηλώσεων', closesLineFor(event.closes)) : '',
    line('Εγγραφές', s.registrations),
    event.partners ? line('Συνοδοί', s.partners) : '',
    event.partners ? line('Σύνολο ατόμων', s.persons) : '',
    event.meal ? line((event.mealLabel || 'Γεύμα') + ' — ΝΑΙ (άτομα)', s.mealYes) : '',
    event.meal ? line((event.mealLabel || 'Γεύμα') + ' — ΟΧΙ', s.mealNo) : ''
  ].join('');
  return {
    subject: (reason === 'closed' ? 'Έκλεισαν οι δηλώσεις: ' : 'Κατάσταση δηλώσεων: ') + event.title + ' (' + s.registrations + ' εγγραφές)',
    html: `<div style="font-family:Arial,sans-serif;color:#102d52;max-width:640px">
<h2 style="margin:0 0 8px">Κατάσταση δηλώσεων συμμετοχής</h2>
<p>${reason === 'closed' ? 'Η προθεσμία δηλώσεων έληξε. ' : ''}Επισυνάπτεται το αρχείο Excel με όλες τις εγγραφές
(καρτέλα «Εγγραφές») και τα σύνολα ανά Επαρχία και Στοά (καρτέλα «Σύνολα»).</p>
<table style="border-collapse:collapse;width:100%;font-size:14px">${rowsHtml}</table>
<p style="color:#6b7a90;font-size:12px;margin-top:16px">Αυτόματο μήνυμα του συστήματος εγγραφών ΕΜΣΤΕ. Το αρχείο περιέχει προσωπικά δεδομένα: να μην προωθείται εκτός Μεγάλης Γραμματείας.</p></div>`
  };
}

export async function sendEventWorkbook(env, event, { reason = 'manual', to = null } = {}) {
  if (!gmailConfigured(env)) return { ok: false, error: 'Το Gmail δεν έχει ρυθμιστεί.' };
  const rows = await loadRegistrations(env, event.id);
  const mail = mailFor(event, rows, reason);
  const ok = await sendGmail(env, {
    ...mail, to: to || recipients(event),
    attachments: [{ filename: workbookFilename(event), type: XLSX_TYPE, data: eventWorkbook(event, rows) }]
  });
  return ok ? { ok: true, count: rows.length, to: to || recipients(event) } : { ok: false, error: 'Το Gmail δεν δέχτηκε το μήνυμα.' };
}

// Από το cron (κάθε 10 λεπτά). Κλείδωμα πριν την αποστολή: exportSentAt γράφεται
// πρώτα και σβήνεται ξανά μόνο αν αποτύχει η αποστολή, ώστε να μη φύγει δύο φορές.
export async function autoExportClosedEvents(env, now = Date.now()) {
  for (const event of getEvents()) {
    if (!event.exportOnClose || event.exportSentAt || !event.closes || event.status === 'draft') continue;
    if (!isClosedByTime(event, now) || Date.parse(event.closes) < AUTO_EXPORT_SINCE) continue;
    const stamp = new Date(now).toISOString();
    try {
      await saveEvent(env, { ...event, exportSentAt: stamp });
      const result = await sendEventWorkbook(env, eventById(event.id) || event, { reason: 'closed' });
      if (!result.ok) await saveEvent(env, { ...event, exportSentAt: null });
    } catch {
      console.error('Automatic event export failed', event.id);
    }
  }
}
