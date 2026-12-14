// Dinner seating plan for the Grand Secretary's Corfu 2026 page
// (webappngdsib.github.io/NGLG-Grand-Secretary/corfu-2026/dinner-tables.html).
// Same sign-in as /api/dinner-names: the Export key once, then a 30-day token.
// It reads only what seating needs (name, salutation, office, lodge, province,
// partners) — never mobiles or emails — and stores the plan (table categories,
// tables and which registration id sits where) in D1, table `seating`.

import { createToken, keyConfigured, keyMatches, tokenValid } from './dinner-names.mjs';

const MAX_BODY = 400000;

async function ensureTable(env) {
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS seating (name TEXT PRIMARY KEY, data TEXT NOT NULL, updated TEXT NOT NULL)'
  ).run();
}

async function guests(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, payload FROM registrations WHERE assembly = 'dec2026' ORDER BY id"
  ).all();
  return results.map(({ id, payload }) => {
    const d = JSON.parse(payload);
    return {
      id, name: String(d.name || ''), surname: String(d.surname || ''),
      salutation: String(d.salutation || ''), statusType: String(d.statusType || ''),
      office: String(d.office || ''), lodge: String(d.lodge || ''), province: String(d.province || ''),
      partners: Math.max(0, Number(d.partner) || 0)
    };
  }).filter(g => !/^test-/i.test(g.name) && (g.name || g.surname));
}

export async function dinnerSeating(request, env) {
  const origin = env.FORM_ORIGIN;
  const allowed = request.headers.get('Origin') === origin;
  const headers = {
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow', 'Vary': 'Origin'
  };
  if (allowed) headers['Access-Control-Allow-Origin'] = origin;
  const json = (status, value) => Response.json(value, { status, headers });

  if (request.method === 'OPTIONS' && allowed) {
    return new Response(null, { status: 204, headers: {
      ...headers, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type'
    } });
  }
  if (!allowed) return json(403, { error: 'Η προέλευση δεν επιτρέπεται.' });
  if (request.method !== 'POST') return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
  if (!keyConfigured(env)) return json(503, { error: 'Η πρόσβαση δεν έχει ρυθμιστεί.' });
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) return json(400, { error: 'Μη έγκυρο αίτημα.' });
  const text = await request.text();
  if (text.length > MAX_BODY) return json(413, { error: 'Το σχέδιο είναι πολύ μεγάλο.' });

  let body;
  try { body = JSON.parse(text); } catch { return json(400, { error: 'Μη έγκυρο αίτημα.' }); }
  let issued = null;
  if (body && typeof body.key === 'string') {
    if (!await keyMatches(env, body.key)) return json(403, { error: 'Το κλειδί δεν είναι σωστό.' });
    issued = await createToken(env);
  } else if (!body || !await tokenValid(env, body.token)) {
    return json(401, { error: 'Απαιτείται νέα σύνδεση.' });
  }

  try {
    await ensureTable(env);
    if (body.action === 'save') {
      if (!body.plan || typeof body.plan !== 'object' || Array.isArray(body.plan)) return json(400, { error: 'Λείπει το σχέδιο.' });
      const current = await env.DB.prepare("SELECT updated FROM seating WHERE name = 'dec2026'").first();
      // Someone else saved in the meantime: refuse instead of overwriting their work.
      if (current && body.base !== current.updated && body.force !== true) {
        return json(409, { error: 'Το σχέδιο άλλαξε από άλλη συσκευή. Φορτώστε ξανά.', updated: current.updated });
      }
      const updated = new Date().toISOString();
      await env.DB.prepare(`INSERT INTO seating (name, data, updated) VALUES ('dec2026', ?, ?)
        ON CONFLICT (name) DO UPDATE SET data = excluded.data, updated = excluded.updated`)
        .bind(JSON.stringify(body.plan), updated).run();
      return json(200, { ok: true, updated, ...(issued || {}) });
    }
    const saved = await env.DB.prepare("SELECT data, updated FROM seating WHERE name = 'dec2026'").first();
    return json(200, {
      ok: true, now: new Date().toISOString(), ...(issued || {}),
      guests: await guests(env),
      plan: saved ? JSON.parse(saved.data) : null, updated: saved ? saved.updated : null
    });
  } catch {
    return json(503, { error: 'Η βάση δεν απάντησε.' });
  }
}
