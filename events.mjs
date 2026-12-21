import events from './public/events.json' with { type: 'json' };

// Ο κατάλογος εκδηλώσεων (public/events.json) είναι η μόνη πηγή για τη φόρμα,
// τον Worker, το email επιβεβαίωσης, το /admin, το Excel και τα στατιστικά.
// Νέα εκδήλωση = νέα εγγραφή στο events.json· ο κωδικός (id) δεν αλλάζει ποτέ,
// ώστε να μένει το ιστορικό στη βάση.
for (const event of events) {
  if (!/^[a-z0-9-]{3,40}$/.test(event.id)) throw new Error('Μη έγκυρος κωδικός εκδήλωσης: ' + event.id);
}

export const EVENTS = Object.freeze(events.map(event => Object.freeze({ ...event })));
export const EVENT_IDS = EVENTS.map(event => event.id);
// Ασφαλές για SQL: οι κωδικοί ελέγχθηκαν παραπάνω (μόνο a-z, 0-9, -).
export const EVENT_SQL_LIST = EVENT_IDS.map(id => `'${id}'`).join(', ');
export const eventById = id => EVENTS.find(event => event.id === id) || null;
export const isOpen = (event, now = Date.now()) =>
  Boolean(event && event.open && (!event.closes || now < Date.parse(event.closes)));
