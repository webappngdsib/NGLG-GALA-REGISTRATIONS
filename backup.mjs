// Νυχτερινό αντίγραφο ασφαλείας ολόκληρης της βάσης (D1) σε JSON.
// GET /backup με κεφαλίδα «Authorization: Bearer <BACKUP_KEY>».
// Το BACKUP_KEY είναι Secret του Worker (τουλάχιστον 32 χαρακτήρες) και το ίδιο
// Secret στο ιδιωτικό αποθετήριο nglg-grammateia-data (GitHub Actions), που
// αποθηκεύει το αρχείο εκεί. Χωρίς BACKUP_KEY η διεύθυνση είναι κλειστή.
const TABLES = ['registrations', 'confirmations', 'seating'];

const json = (status, body) => new Response(JSON.stringify(body), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }
});

async function sameSecret(a, b) {
  const enc = new TextEncoder();
  const [x, y] = await Promise.all([a, b].map(v => crypto.subtle.digest('SHA-256', enc.encode(v))));
  const ax = new Uint8Array(x), ay = new Uint8Array(y);
  let diff = 0;
  for (let i = 0; i < ax.length; i++) diff |= ax[i] ^ ay[i];
  return diff === 0;
}

export async function backupDatabase(request, env) {
  if (request.method !== 'GET') return json(405, { error: 'Μη επιτρεπτή μέθοδος.' });
  const expected = String(env.BACKUP_KEY || '');
  const given = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  if (expected.length < 32 || !given || !await sameSecret(given, expected)) return json(401, { error: 'Χωρίς πρόσβαση.' });
  const tables = {};
  for (const table of TABLES) {
    const rows = [];
    let offset = 0;
    try {
      for (;;) {
        const { results } = await env.DB.prepare(`SELECT * FROM ${table} ORDER BY rowid LIMIT 500 OFFSET ?`).bind(offset).all();
        rows.push(...results);
        if (results.length < 500) break;
        offset += 500;
      }
    } catch {
      // Ο πίνακας δεν υπάρχει ακόμη (π.χ. seating πριν την πρώτη χρήση).
    }
    tables[table] = rows;
  }
  return json(200, { ok: true, created: new Date().toISOString(), tables });
}
