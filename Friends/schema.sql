PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
 id TEXT PRIMARY KEY, subject TEXT NOT NULL UNIQUE, analytics TEXT NOT NULL UNIQUE,
 handle TEXT UNIQUE, name TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS sessions(
 hash TEXT PRIMARY KEY, user TEXT NOT NULL REFERENCES users(id), expires INTEGER NOT NULL,
 available INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS presence ON sessions(user,available);
CREATE INDEX IF NOT EXISTS timeout ON sessions(expires);
CREATE TABLE IF NOT EXISTS contacts(
 sender TEXT NOT NULL REFERENCES users(id), recipient TEXT NOT NULL REFERENCES users(id),
 status TEXT NOT NULL CHECK(status IN ('pending','friend','blocked')),
 CHECK(sender<>recipient), PRIMARY KEY(sender,recipient)
);
CREATE UNIQUE INDEX IF NOT EXISTS pair ON contacts(min(sender,recipient),max(sender,recipient));
CREATE INDEX IF NOT EXISTS incoming ON contacts(recipient);
CREATE TABLE IF NOT EXISTS invites(
 id TEXT PRIMARY KEY, sender TEXT NOT NULL REFERENCES users(id), recipient TEXT NOT NULL REFERENCES users(id),
 code TEXT NOT NULL, expires INTEGER NOT NULL, UNIQUE(sender,recipient)
);
CREATE INDEX IF NOT EXISTS inbox ON invites(recipient);
CREATE TRIGGER IF NOT EXISTS revoke_invites AFTER DELETE ON contacts BEGIN
 DELETE FROM invites WHERE (sender=old.sender AND recipient=old.recipient) OR (sender=old.recipient AND recipient=old.sender);
END;
CREATE TRIGGER IF NOT EXISTS block_invites AFTER UPDATE ON contacts WHEN new.status='blocked' BEGIN
 DELETE FROM invites WHERE (sender=new.sender AND recipient=new.recipient) OR (sender=new.recipient AND recipient=new.sender);
END;
