CREATE TABLE IF NOT EXISTS users (
  sub TEXT PRIMARY KEY,
  email TEXT,
  name TEXT,
  picture TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_sub ON sessions(sub);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS libraries (
  sub TEXT PRIMARY KEY,
  data TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
);

-- Shared cache of the latest English chapters for each series (populated by
-- POST /updates and the scheduled cron refresh). Keyed by AniList ID.
CREATE TABLE IF NOT EXISTS series_latest (
  al_id TEXT PRIMARY KEY,
  md_id TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  latest TEXT NOT NULL DEFAULT '[]',
  checked_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_series_latest_checked ON series_latest(checked_at);

-- Series/manga requests submitted by readers via the floating "Request" button.
-- Reviewed by the admin (the official Gmail account) in the in-app Admin panel.
CREATE TABLE IF NOT EXISTS requests (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  chapters TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'new',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_requests_created ON requests(created_at DESC);
