-- Dinner seating plan (created on first use by seating.mjs as well).
CREATE TABLE IF NOT EXISTS seating (
  name TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated TEXT NOT NULL
);
