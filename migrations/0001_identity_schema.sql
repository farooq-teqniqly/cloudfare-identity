-- Names, audiences, and login identifiers are case-insensitively unique via COLLATE NOCASE;
-- original casing is stored as given. NOCASE folds ASCII letters only, so non-ASCII
-- case variants (e.g. accented letters) remain distinct.
-- Foreign keys use the default NO ACTION on purpose: deletes are intentionally restrictive,
-- so offboarding must remove access rows (then logins/roles) before the parent row.
-- Login cardinality: the schema guarantees a login belongs to exactly one user (NOT NULL FK)
-- and a user has at most one login (UNIQUE). The write path must insert user and login
-- atomically (one D1 batch) so no user exists without a login.
CREATE TABLE applications (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 10
    AND instr(id, char(0)) = 0
    AND id GLOB 'APP-*'
    AND substr(id, 5) NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
  ),
  name TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(name, char(9, 10, 11, 12, 13, 32))) > 0),
  audience TEXT NOT NULL COLLATE NOCASE UNIQUE CHECK (length(trim(audience, char(9, 10, 11, 12, 13, 32))) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) CHECK (
    updated_at IS strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
  )
);

CREATE TABLE roles (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 10
    AND instr(id, char(0)) = 0
    AND id GLOB 'ROL-*'
    AND substr(id, 5) NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
  ),
  application_id TEXT NOT NULL REFERENCES applications (id),
  name TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(name, char(9, 10, 11, 12, 13, 32))) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) CHECK (
    updated_at IS strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
  ),
  UNIQUE (application_id, name),
  UNIQUE (id, application_id)
);

CREATE TABLE users (
  id TEXT PRIMARY KEY NOT NULL CHECK (
    length(id) = 10
    AND instr(id, char(0)) = 0
    AND id GLOB 'USR-*'
    AND substr(id, 5) NOT GLOB '*[^0-9A-HJKMNP-TV-Z]*'
  ),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) CHECK (
    updated_at IS strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
  )
);

CREATE TABLE logins (
  user_id TEXT NOT NULL UNIQUE REFERENCES users (id),
  provider_name TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(provider_name, char(9, 10, 11, 12, 13, 32))) > 0),
  provider_identifier TEXT NOT NULL COLLATE NOCASE CHECK (length(trim(provider_identifier, char(9, 10, 11, 12, 13, 32))) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) CHECK (
    updated_at IS strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
  ),
  PRIMARY KEY (provider_name, provider_identifier)
);

CREATE TABLE access (
  user_id TEXT NOT NULL REFERENCES users (id),
  application_id TEXT NOT NULL REFERENCES applications (id),
  role_id TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) CHECK (
    updated_at IS strftime('%Y-%m-%dT%H:%M:%fZ', updated_at)
  ),
  PRIMARY KEY (user_id, application_id),
  FOREIGN KEY (role_id, application_id) REFERENCES roles (id, application_id)
);

CREATE TRIGGER applications_set_updated_at
AFTER UPDATE ON applications
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE applications
  SET updated_at = max(
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds')
  )
  WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER roles_set_updated_at
AFTER UPDATE ON roles
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE roles
  SET updated_at = max(
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds')
  )
  WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER users_set_updated_at
AFTER UPDATE ON users
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE users
  SET updated_at = max(
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds')
  )
  WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER logins_set_updated_at
AFTER UPDATE ON logins
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE logins
  SET updated_at = max(
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds')
  )
  WHERE rowid = NEW.rowid;
END;

CREATE TRIGGER access_set_updated_at
AFTER UPDATE ON access
WHEN NEW.updated_at = OLD.updated_at
BEGIN
  UPDATE access
  SET updated_at = max(
    strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
    strftime('%Y-%m-%dT%H:%M:%fZ', OLD.updated_at, '+0.001 seconds')
  )
  WHERE rowid = NEW.rowid;
END;
