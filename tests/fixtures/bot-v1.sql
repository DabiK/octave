-- Base d'un bot telle que la première version la créait. Figée : elle prouve qu'un bot existant passe aux suivantes.
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE facts (
  seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, text TEXT NOT NULL, subject TEXT NOT NULL, kind TEXT NOT NULL,
  trust TEXT NOT NULL, author TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', essential TEXT NOT NULL DEFAULT 'no',
  created_at TEXT NOT NULL, valid_from TEXT NOT NULL, valid_to TEXT, superseded_by TEXT, merged_from TEXT,
  source_label TEXT NOT NULL, source_at TEXT NOT NULL, source_session TEXT, source_exchange INTEGER,
  reads INTEGER NOT NULL DEFAULT 0, last_read_at TEXT, version INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE INDEX facts_by_subject ON facts (status, subject);
CREATE VIRTUAL TABLE facts_text USING fts5 (text, subject, content='facts', content_rowid='seq', tokenize="unicode61 remove_diacritics 2");
CREATE TRIGGER facts_insert AFTER INSERT ON facts BEGIN INSERT INTO facts_text (rowid, text, subject) VALUES (new.seq, new.text, new.subject); END;
CREATE TRIGGER facts_delete AFTER DELETE ON facts BEGIN INSERT INTO facts_text (facts_text, rowid, text, subject) VALUES ('delete', old.seq, old.text, old.subject); END;
CREATE TRIGGER facts_update AFTER UPDATE OF text, subject ON facts BEGIN
  INSERT INTO facts_text (facts_text, rowid, text, subject) VALUES ('delete', old.seq, old.text, old.subject);
  INSERT INTO facts_text (rowid, text, subject) VALUES (new.seq, new.text, new.subject); END;
CREATE TABLE pages (subject TEXT PRIMARY KEY, body TEXT NOT NULL, generated_at TEXT NOT NULL, facts TEXT NOT NULL) STRICT;
CREATE TABLE exchanges (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, origin TEXT NOT NULL, label TEXT NOT NULL, session TEXT,
  request TEXT NOT NULL, reply TEXT, status TEXT NOT NULL) STRICT;
CREATE TABLE goals (id TEXT PRIMARY KEY, title TEXT NOT NULL, why TEXT NOT NULL, done_when TEXT NOT NULL, deadline TEXT, limits TEXT, review TEXT NOT NULL,
  budget INTEGER NOT NULL, status TEXT NOT NULL, created_at TEXT NOT NULL, next_text TEXT, next_at TEXT, waiting_for TEXT, next_review_at TEXT, trust TEXT NOT NULL DEFAULT 'agent', origin TEXT NOT NULL DEFAULT 'agent', pending INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0, stalled INTEGER NOT NULL DEFAULT 0, reviewed_log INTEGER NOT NULL DEFAULT 0) STRICT;
CREATE TABLE goal_log (id INTEGER PRIMARY KEY AUTOINCREMENT, goal TEXT NOT NULL REFERENCES goals (id) ON DELETE CASCADE, at TEXT NOT NULL,
  kind TEXT NOT NULL, text TEXT NOT NULL, source TEXT, trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE automations (id TEXT PRIMARY KEY, name TEXT NOT NULL, instruction TEXT NOT NULL, type TEXT NOT NULL, expression TEXT, timezone TEXT, at TEXT,
  secret TEXT, enabled INTEGER NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, next_at TEXT, last_at TEXT, last_result TEXT,
  trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE inbound (id TEXT PRIMARY KEY, at TEXT NOT NULL, source TEXT NOT NULL, origin TEXT NOT NULL, ref TEXT, text TEXT NOT NULL, prompt TEXT NOT NULL,
  status TEXT NOT NULL, deposited INTEGER NOT NULL DEFAULT 0, trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE channels (id TEXT PRIMARY KEY, name TEXT NOT NULL, url TEXT NOT NULL, enabled INTEGER NOT NULL) STRICT;
CREATE TABLE outbound (id TEXT PRIMARY KEY, at TEXT NOT NULL, channel TEXT, channel_name TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
  error TEXT, decided_at TEXT, changed_at TEXT NOT NULL, trust TEXT NOT NULL DEFAULT 'agent') STRICT;
CREATE TABLE notifications (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, at TEXT NOT NULL, kind TEXT NOT NULL, title TEXT NOT NULL,
  text TEXT NOT NULL, read INTEGER NOT NULL DEFAULT 0, view TEXT, ref TEXT) STRICT;
CREATE TABLE passes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, status TEXT NOT NULL, started_at TEXT NOT NULL,
  finished_at TEXT, summary TEXT NOT NULL DEFAULT '', operations TEXT NOT NULL DEFAULT '[]', rejected TEXT NOT NULL DEFAULT '[]', cost REAL,
  cursor INTEGER, outside INTEGER, undo TEXT) STRICT;
