-- Event catalogue managed at /admin/events (also created and seeded from public/events.json by the Worker).
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  created TEXT NOT NULL,
  updated TEXT NOT NULL
);

-- Registrations deleted from /admin are kept here, so they can be restored from the database if needed.
CREATE TABLE IF NOT EXISTS deleted_registrations (
  id INTEGER PRIMARY KEY,
  assembly TEXT NOT NULL,
  mobile TEXT NOT NULL,
  created TEXT NOT NULL,
  payload TEXT NOT NULL,
  deleted TEXT NOT NULL
);
