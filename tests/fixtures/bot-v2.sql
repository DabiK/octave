-- Deuxième étape de la base d'un bot, telle qu'elle a été publiée (#166). Ne change plus.
CREATE TABLE sessions (id TEXT PRIMARY KEY, created_at TEXT NOT NULL, changed_at TEXT NOT NULL, title TEXT NOT NULL, mission TEXT NOT NULL, folder TEXT NOT NULL,
  model TEXT, effort TEXT, status TEXT NOT NULL, session TEXT, owed TEXT, questions TEXT NOT NULL DEFAULT '[]', reply TEXT, problem TEXT, trust TEXT NOT NULL,
  wakes INTEGER NOT NULL DEFAULT 0, event TEXT) STRICT;
CREATE TABLE session_orders (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, session TEXT NOT NULL REFERENCES sessions (id) ON DELETE CASCADE,
  at TEXT NOT NULL, kind TEXT NOT NULL, text TEXT, question TEXT) STRICT;
