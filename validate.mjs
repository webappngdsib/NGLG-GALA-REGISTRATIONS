import catalog from './public/catalog.json' with { type: 'json' };
import { sanitizeForm_, validateForm_, normalizeRegistrationLodge } from './reports.mjs';

// Απόλυτο ανώτατο όριο συνοδών· το όριο κάθε εκδήλωσης (maxPartners) ελέγχεται στο reports.mjs.
export const MAX_PARTNERS = 10;

export function validate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) ||
      Object.values(raw).some(value => !['string', 'number'].includes(typeof value) || String(value).length > 254)) {
    throw new Error('Μη έγκυρα πεδία.');
  }
  const data = sanitizeForm_(raw);
  validateForm_(data);
  if (raw.partner !== undefined && Number.isSafeInteger(Number(raw.partner)) && Number(raw.partner) > MAX_PARTNERS) {
    throw new Error(`Οι συνοδοί είναι έως ${MAX_PARTNERS}.`);
  }
  if (raw.partner === undefined || !Number.isSafeInteger(Number(raw.partner)) || Number(raw.partner) < 0 ||
      !normalizeRegistrationLodge(data, catalog.lodges)) {
    throw new Error('Ελέγξτε τη στοά και τους συνοδούς.');
  }
  return data;
}
