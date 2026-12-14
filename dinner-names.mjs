// Private list of December dinner registrations for the Grand Secretary's
// Corfu 2026 page (webappngdsib.github.io/NGLG-Grand-Secretary/corfu-2026/).
// Sign-in with EXPORT_ACCESS_KEY once; the Worker answers with a signed,
// read-only token (30 days) that can fetch only name, surname, office, lodge
// and number of partners — never mobiles or emails. The key itself is never
// stored by the page.

const encoder = new TextEncoder();
const TOKEN_SECONDS = 30 * 24 * 60 * 60;

export const keyConfigured = env => typeof env.EXPORT_ACCESS_KEY === 'string' && env.EXPORT_ACCESS_KEY.length >= 24;
const hex = bytes => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');

async function sign(env, message) {
  const key = await crypto.subtle.importKey('raw', encoder.encode('nglg-dinner-names:' + env.EXPORT_ACCESS_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(message)));
}

function sameBytes(a, b) {
  return a.byteLength === b.byteLength && crypto.subtle.timingSafeEqual(a, b);
}

export async function keyMatches(env, key) {
  if (typeof key !== 'string' || !key || key.length > 256) return false;
  const [actual, expected] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(key)),
    crypto.subtle.digest('SHA-256', encoder.encode(env.EXPORT_ACCESS_KEY))
  ]);
  return sameBytes(actual, expected);
}

export async function createToken(env) {
  const expires = Math.floor(Date.now() / 1000) + TOKEN_SECONDS;
  return { token: 'names.' + expires + '.' + hex(await sign(env, 'names:' + expires)), expires };
}

export async function tokenValid(env, token) {
  const match = /^names\.(\d{10})\.([a-f0-9]{64})$/.exec(typeof token === 'string' ? token : '');
  if (!match || Number(match[1]) <= Date.now() / 1000) return false;
  const actual = Uint8Array.from(match[2].match(/../g), byte => parseInt(byte, 16));
  return sameBytes(actual, await sign(env, 'names:' + match[1]));
}

export async function dinnerNames(request, env) {
  const origin = env.FORM_ORIGIN;
  const allowed = request.headers.get('Origin') === origin;
  const headers = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'X-Robots-Tag': 'noindex, nofollow',
    'Vary': 'Origin'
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
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '') ||
      Number(request.headers.get('Content-Length')) > 2000) return json(400, { error: 'Μη έγκυρο αίτημα.' });

  let body;
  try { body = JSON.parse(await request.text()); } catch { return json(400, { error: 'Μη έγκυρο αίτημα.' }); }
  let issued = null;
  if (body && typeof body.key === 'string') {
    if (!await keyMatches(env, body.key)) return json(403, { error: 'Το κλειδί δεν είναι σωστό.' });
    issued = await createToken(env);
  } else if (!body || !await tokenValid(env, body.token)) {
    return json(401, { error: 'Απαιτείται νέα σύνδεση.' });
  }

  try {
    const { results } = await env.DB.prepare(
      "SELECT payload FROM registrations WHERE assembly = 'dec2026' ORDER BY id"
    ).all();
    const rows = results.map(({ payload }) => {
      const data = JSON.parse(payload);
      return {
        name: String(data.name || ''), surname: String(data.surname || ''),
        office: String(data.office || ''), lodge: String(data.lodge || ''),
        partners: Math.max(0, Number(data.partner) || 0)
      };
    });
    return json(200, { ok: true, updated: new Date().toISOString(), ...(issued || {}), rows });
  } catch {
    return json(503, { error: 'Η ανάγνωση απέτυχε.' });
  }
}
