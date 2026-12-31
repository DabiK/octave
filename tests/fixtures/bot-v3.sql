-- Messageries. `address` : où répondre, décidé à l'arrivée du message, et effacé quand la personne n'est plus reliée. `joined` : message réuni
-- avec un autre, qui porte le tour des deux. `tried` : un tour s'est ouvert, le modèle n'a rien répondu, il y en aura un autre.
ALTER TABLE inbound ADD COLUMN address TEXT;
ALTER TABLE inbound ADD COLUMN joined TEXT;
ALTER TABLE inbound ADD COLUMN tried INTEGER NOT NULL DEFAULT 0;
-- D'où la personne a demandé ce travail : la réponse du bot, quand la session finit, y repart.
ALTER TABLE sessions ADD COLUMN link TEXT;
ALTER TABLE sessions ADD COLUMN address TEXT;
-- `purpose` : send demandé par l'agent, reply à un message reçu, notice et command écrits par Octave. `event` : le message auquel il répond.
ALTER TABLE outbound ADD COLUMN purpose TEXT NOT NULL DEFAULT 'send';
ALTER TABLE outbound ADD COLUMN address TEXT;
ALTER TABLE outbound ADD COLUMN choices TEXT;
ALTER TABLE outbound ADD COLUMN parts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE outbound ADD COLUMN event TEXT;
CREATE TABLE links (id TEXT PRIMARY KEY, type TEXT NOT NULL UNIQUE, credentials TEXT NOT NULL, account TEXT NOT NULL, person TEXT, linked_at TEXT, address TEXT, cursor TEXT,
  code TEXT, code_until TEXT, tries INTEGER NOT NULL DEFAULT 0, noticed INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL) STRICT;
CREATE TABLE choices (seq INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, link TEXT NOT NULL, command TEXT NOT NULL) STRICT;
