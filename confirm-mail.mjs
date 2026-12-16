import { confirmation } from './reports.mjs';
import { gmailConfigured, sendGmail } from './gmail.mjs';

// Delivery state of the confirmation email of every registration, so a failed
// email is retried automatically by the cron and /admin shows who got one.
// Older registrations (before 16/12/2026) have no row here: state unknown.
const MAX_ATTEMPTS = 8;
let tableReady;

export function ensureConfirmations(env) {
  tableReady ??= env.DB.prepare(`CREATE TABLE IF NOT EXISTS confirmations (
    registration_id INTEGER PRIMARY KEY,
    state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    is_update INTEGER NOT NULL DEFAULT 0,
    updated TEXT NOT NULL
  )`).run().catch(error => { tableReady = undefined; throw error; });
  return tableReady;
}

async function sendTwice(env, mail) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      if (await sendGmail(env, mail)) return true;
    } catch {
      console.error('Confirmation Gmail attempt failed');
    }
    if (attempt === 0) await new Promise(resolve => setTimeout(resolve, 1500));
  }
  return false;
}

export async function deliverConfirmation(env, id, data, { updated = false, test = false } = {}) {
  let sent = false;
  if (!gmailConfigured(env)) {
    console.error('Confirmation not sent: Gmail secrets missing');
  } else {
    let mail = null;
    try {
      mail = confirmation(data, { updated });
      if (test) mail.subject = '[ΔΟΚΙΜΗ] ' + mail.subject;
      // Copy of every confirmation to the Grand Chancellery (CONFIRM_BCC, comma separated).
      const bcc = String(env.CONFIRM_BCC ?? 'grand.chancellor@nglgreece.gr').split(',').map(v => v.trim())
        .filter(address => address && address.toLowerCase() !== String(mail.to).toLowerCase());
      if (bcc.length) mail.bcc = bcc;
    } catch {
      console.error('Confirmation email could not be built for registration', id);
    }
    if (mail) sent = await sendTwice(env, mail);
    if (!sent) console.error('Confirmation Gmail delivery failed for registration', id);
  }
  try {
    await ensureConfirmations(env);
    await env.DB.prepare(`
      INSERT INTO confirmations (registration_id, state, attempts, is_update, updated) VALUES (?, ?, 1, ?, ?)
      ON CONFLICT (registration_id) DO UPDATE SET state = excluded.state,
        attempts = confirmations.attempts + 1, is_update = excluded.is_update, updated = excluded.updated
    `).bind(id, sent ? 'sent' : 'failed', updated ? 1 : 0, new Date().toISOString()).run();
  } catch {
    console.error('Confirmation state write failed for registration', id);
  }
  return sent;
}

// Called by the cron: resend confirmations that failed (up to MAX_ATTEMPTS).
export async function retryFailedConfirmations(env) {
  if (!gmailConfigured(env)) return;
  await ensureConfirmations(env);
  const { results } = await env.DB.prepare(`
    SELECT c.registration_id AS id, c.is_update, r.assembly, r.payload
    FROM confirmations c JOIN registrations r ON r.id = c.registration_id
    WHERE c.state = 'failed' AND c.attempts < ? ORDER BY c.registration_id LIMIT 20
  `).bind(MAX_ATTEMPTS).all();
  for (const row of results) {
    let data;
    try { data = JSON.parse(row.payload); } catch { continue; }
    const sent = await deliverConfirmation(env, row.id, data, { updated: row.is_update === 1, test: row.assembly.startsWith('test-') });
    console.log('Confirmation retry', row.id, sent ? 'sent' : 'failed');
  }
}

export async function confirmationStates(env) {
  try {
    await ensureConfirmations(env);
    const { results } = await env.DB.prepare('SELECT registration_id, state, attempts, updated FROM confirmations').all();
    return new Map(results.map(row => [row.registration_id, row]));
  } catch {
    return new Map();
  }
}
