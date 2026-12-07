import catalog from './public/catalog.json' with { type: 'json' };
import { sanitizeForm_, validateForm_, normalizeRegistrationLodge } from './reports.mjs';

export function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.values(raw).some(value => !['string', 'number'].includes(typeof value) || String(value).length > 254)) {
    throw new Error('Μη έγκυρα πεδία.');
  }
  const data = sanitizeForm_(raw);
  validateForm_(data);
  if (raw.partner === undefined || !Number.isSafeInteger(Number(raw.partner)) || Number(raw.partner) < 0 ||
      !normalizeRegistrationLodge(data, catalog.lodges)) {
    throw new Error('Ελέγξτε τη στοά και τους συνοδούς.');
  }
  return data;
}
