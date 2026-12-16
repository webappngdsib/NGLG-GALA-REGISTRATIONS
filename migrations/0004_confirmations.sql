-- Delivery state of the confirmation email per registration (also created automatically by the Worker).
CREATE TABLE IF NOT EXISTS confirmations (
  registration_id INTEGER PRIMARY KEY,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  is_update INTEGER NOT NULL DEFAULT 0,
  updated TEXT NOT NULL
);
