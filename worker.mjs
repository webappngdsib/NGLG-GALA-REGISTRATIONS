import { morningReport } from './reports.mjs';
import { validate } from './validate.mjs';
import { exportRegistrations } from './export-workbook.mjs';
import { handleAdmin } from './admin.mjs';
import { dinnerNames } from './dinner-names.mjs';
import { dinnerSeating } from './seating.mjs';
import { gmailConfigured, sendGmail } from './gmail.mjs';
import { deliverConfirmation, retryFailedConfirmations } from './confirm-mail.mjs';
import { getEvents, eventSqlList, eventById, isOpen, publicEvent, refreshEvents } from './events.mjs';
import { autoExportClosedEvents } from './event-mail.mjs';
import { backupDatabase } from './backup.mjs';

// Events live in the D1 table «events» (managed at /admin/events; seeded from
// public/events.json). Each has a status (draft/open/closed) and a deadline
// ("closes", UTC). The private /admin page can still add entries after that.

const athensDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Athens' });
const mailRecipients = value => (value || '').split(',').map(item => item.trim()).filter(Boolean);

async function sendDailyReport(event, env) {
  // Stopped on 16/12/2026 at the request of the Grand Secretariat: the morning
  // report is sent only if DAILY_REPORT_ENABLED=true is set again.
  if (env.DAILY_REPORT_ENABLED !== 'true') return;
  if (env.REGISTRATIONS_OPEN !== 'true' || !gmailConfigured(env)) return;
  const day = athensDate.format(new Date(event.scheduledTime));
  if (day < '2026-11-20' || day > '2026-12-18' || (env.DAILY_START_DATE && day < env.DAILY_START_DATE)) return;
  const at = new Date(event.scheduledTime);
  if (at.getUTCHours() * 60 + at.getUTCMinutes() < 7 * 60 + 30) return;
  const to = mailRecipients(env.DAILY_TO);
  if (!to.length) return;

  const claimed = await env.DB.prepare(
    "INSERT INTO daily_mail(day, state) VALUES (?, 'pending') ON CONFLICT(day) DO NOTHING RETURNING day"
  ).bind(day).first();
  if (!claimed) return;

  let sent = false;
  try {
    const { results } = await env.DB.prepare(
      "SELECT payload FROM registrations WHERE assembly = 'dec2026' ORDER BY id"
    ).all();
    const entries = results.map(({ payload }) => {
      const data = JSON.parse(payload);
      return [data.name, data.surname, data.salutation, data.office, data.province, data.lodge, data.partner];
    });
    const report = morningReport(entries, day.split('-').reverse().join('/'));
    sent = await sendGmail(env, { ...report, to, bcc: mailRecipients(env.DAILY_BCC) });
  } catch {
    console.error('Daily Gmail report failed');
  }
  await env.DB.prepare('UPDATE daily_mail SET state=? WHERE day=?').bind(sent ? 'sent' : 'failed', day).run();
}

async function testAccess(request) {
  const key = request.headers.get('X-NGLG-Test-Key');
  if (!key || !/^[a-f0-9]{48}$/.test(key) || Date.now() >= Date.parse('2026-11-27T23:59:59Z')) return false;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  const expected = Uint8Array.from('820ec1929db89e1e9355ac0e6172035c404fd96de68c23caa93cc68657e8cb43'.match(/../g), byte => parseInt(byte, 16));
  return crypto.subtle.timingSafeEqual(digest, expected);
}

export default {
  async scheduled(event, env) {
    // Every 10 minutes: resend confirmation emails that failed.
    await refreshEvents(env);
    await retryFailedConfirmations(env);
    await autoExportClosedEvents(env);
    await sendDailyReport(event, env);
  },

  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    await refreshEvents(env);
    if (pathname === '/export') return exportRegistrations(request, env);
    if (pathname === '/backup') return backupDatabase(request, env);
    if (pathname === '/admin' || pathname.startsWith('/admin/')) return handleAdmin(request, env);
    if (pathname === '/api/dinner-names') return dinnerNames(request, env);
    if (pathname === '/api/dinner-seating') return dinnerSeating(request, env);
    const allowedOrigin = request.headers.get('Origin') === env.FORM_ORIGIN;
    const headers = {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Vary': 'Origin, X-NGLG-Test-Key'
    };
    if (allowedOrigin) headers['Access-Control-Allow-Origin'] = env.FORM_ORIGIN;
    const json = (status, value) => Response.json(value, { status, headers });

    if (request.method === 'OPTIONS' && allowedOrigin && ['/health', '/api/registrations', '/api/stats', '/api/events'].includes(pathname)) {
      return new Response(null, { status: 204, headers: {
        ...headers,
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-NGLG-Test-Key'
      } });
    }
    const test = allowedOrigin && await testAccess(request);
    if (request.method === 'GET' && pathname === '/health') {
      try {
        await env.DB.prepare('SELECT 1 AS ready FROM registrations LIMIT 1').first();
        return json(200, { ok: true, registrationsOpen: env.REGISTRATIONS_OPEN === 'true', serverTime: Date.now(), events: getEvents().filter(event => isOpen(event)).map(event => event.id), ...(test ? { testReady: gmailConfigured(env) } : {}) });
      } catch {
        return json(503, { ok: false });
      }
    }
    // Public aggregate counts for the Grand Secretary's Corfu page: numbers only,
    // never names, mobiles or emails. Test entries ('test-…') are excluded.
    if (pathname === '/api/stats') {
      if (request.method !== 'GET') return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
      try {
        const { results } = await env.DB.prepare(`
          SELECT assembly, COUNT(*) AS registrations,
                 COALESCE(SUM(MAX(0, CAST(COALESCE(json_extract(payload, '$.partner'), 0) AS INTEGER))), 0) AS partners
          FROM registrations WHERE assembly IN (${eventSqlList()}) GROUP BY assembly
        `).all();
        const stats = {};
        for (const { id: key } of getEvents()) {
          const row = results.find(item => item.assembly === key) || {};
          const registrations = Number(row.registrations) || 0;
          const partners = Number(row.partners) || 0;
          stats[key] = { registrations, partners, total: registrations + partners };
        }
        return json(200, { ok: true, updated: new Date().toISOString(), ...stats });
      } catch {
        return json(503, { ok: false });
      }
    }
    // Public list for the form: everything except drafts and private fields.
    if (pathname === '/api/events') {
      if (request.method !== 'GET') return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
      return Response.json({ ok: true, events: getEvents().filter(event => event.status !== 'draft').map(publicEvent) },
        { headers: { ...headers, 'Cache-Control': 'public, max-age=60' } });
    }
    if (pathname !== '/api/registrations') return json(404, { error: 'Η σελίδα δεν βρέθηκε.' });
    if (!allowedOrigin) return json(403, { error: 'Η προέλευση της φόρμας δεν επιτρέπεται.' });
    if (request.method !== 'POST') return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
    if (request.headers.has('X-NGLG-Test-Key') && !test) return json(403, { error: 'Ο σύνδεσμος δοκιμής δεν είναι έγκυρος ή έχει λήξει.' });
    if (!test && env.REGISTRATIONS_OPEN !== 'true') return json(503, { error: 'Οι δηλώσεις δεν έχουν ανοίξει ακόμη.' });
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) {
      return json(415, { error: 'Μη έγκυρη υποβολή.' });
    }

    let data;
    try {
      const decoder = new TextDecoder();
      let body = '';
      let bytes = 0;
      for await (const chunk of request.body || []) {
        bytes += chunk.byteLength;
        if (bytes > 12000) return json(413, { error: 'Υπερβολικά μεγάλη δήλωση.' });
        body += decoder.decode(chunk, { stream: true });
      }
      data = validate(JSON.parse(body + decoder.decode()));
      if (test && (data.name !== 'ΔΟΚΙΜΗ' || data.surname !== 'ΕΓΓΡΑΦΗΣ' ||
          data.mobile !== '6900000000' || data.email !== 'info@nglgreece.gr')) {
        throw new Error('Χρησιμοποίησε τα προσυμπληρωμένα δοκιμαστικά στοιχεία.');
      }
    } catch (error) {
      return json(400, { error: error instanceof SyntaxError ? 'Μη έγκυρη δήλωση.' : error.message });
    }
    if (!test && !isOpen(eventById(data.assembly))) {
      return json(403, { error: 'Οι δηλώσεις για «' + (eventById(data.assembly)?.title || data.assembly) + '» έχουν κλείσει.' });
    }

    let registrationId;
    try {
      const row = await env.DB.prepare(`
        INSERT INTO registrations (assembly, mobile, created, payload)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (assembly, mobile) DO NOTHING
        RETURNING id
      `).bind(test ? 'test-' + data.assembly : data.assembly, data.mobile, new Date().toISOString(), JSON.stringify(data)).first();
      if (!row) return json(409, { error: 'DUPLICATE_MOBILE: Υπάρχει ήδη εγγραφή με αυτό το κινητό.' });
      registrationId = row.id;
    } catch {
      console.error('D1 registration write failed');
      return json(503, { error: 'Η καταχώριση απέτυχε. Δοκιμάστε ξανά.' });
    }
    const emailSent = await deliverConfirmation(env, registrationId, data, { test });
    return json(201, { emailSent });
  }
};
