CREATE TABLE IF NOT EXISTS users (
  sub TEXT PRIMARY KEY,
  email TEXT,
  name TEXT,
  picture TEXT,
  public_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- public_id index/column is ensured lazily in code (existing DBs may lack the column).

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

-- Per-user app settings (content filter, content/reader preferences, theme,
-- home section order/visibility) stored as JSON keyed by user id (sub).
CREATE TABLE IF NOT EXISTS user_settings (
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

-- Comments on series/manga pages and individual chapters.
-- Keyed by AniList ID (al_id) and optional chapter ID (chapter_id), owned by a user (sub).
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  al_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL DEFAULT '',
  -- NOT NULL on purpose: D1/SQLite cannot drop this constraint, and anonymous
  -- comments anchor to the reserved "Anonymous" user row (seeded at runtime)
  -- instead of using NULL.
  sub TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  parent_id TEXT DEFAULT NULL REFERENCES comments(id) ON DELETE CASCADE,
  delete_token TEXT,
  FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_comments_al_id ON comments(al_id);
CREATE INDEX IF NOT EXISTS idx_comments_al_created ON comments(al_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_comments_chapter ON comments(al_id, chapter_id, created_at DESC);

-- One reaction per signed-in user per comment; changing vote replaces the previous vote.
CREATE TABLE IF NOT EXISTS comment_reactions (
  comment_id TEXT NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  sub TEXT NOT NULL REFERENCES users(sub) ON DELETE CASCADE,
  vote TEXT NOT NULL CHECK (vote IN ('like', 'dislike')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (comment_id, sub)
);
CREATE INDEX IF NOT EXISTS idx_comment_reactions_comment ON comment_reactions(comment_id, vote);


-- Community uploads: user-submitted series + chapters + pages (reviewed by admin).
CREATE TABLE IF NOT EXISTS submissions (
  id TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  user_name TEXT NOT NULL DEFAULT '',
  user_picture TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  alt_titles TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  type TEXT NOT NULL DEFAULT 'manga',
  work_status TEXT NOT NULL DEFAULT 'ongoing',
  genres TEXT NOT NULL DEFAULT '[]',
  content_rating TEXT NOT NULL DEFAULT 'safe',
  cover_key TEXT NOT NULL DEFAULT '',
  rights_confirmed INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  admin_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  reviewed_at INTEGER NOT NULL DEFAULT 0,
  reviewed_by TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_submissions_sub ON submissions(sub);
CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_submissions_created ON submissions(created_at DESC);

CREATE TABLE IF NOT EXISTS sub_chapters (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL,
  number TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sub_chapters_sub ON sub_chapters(submission_id, created_at ASC);

CREATE TABLE IF NOT EXISTS sub_pages (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  idx INTEGER NOT NULL,
  r2_key TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'image/webp',
  size INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE,
  FOREIGN KEY (chapter_id) REFERENCES sub_chapters(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sub_pages_chapter ON sub_pages(chapter_id, idx ASC);

-- Reports on published community series.
CREATE TABLE IF NOT EXISTS sub_reports (
  id TEXT PRIMARY KEY,
  submission_id TEXT NOT NULL,
  reporter_sub TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  FOREIGN KEY (submission_id) REFERENCES submissions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sub_reports_submission ON sub_reports(submission_id, created_at DESC);

-- Rate limit buckets for community uploads/reports.
CREATE TABLE IF NOT EXISTS sub_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);

-- Overlap lock for the scheduled cache refresh (single row, id='refresh').
-- started_at = when the current/last run claimed the lock; finished_at = 0
-- while a run is in progress. A run whose lock is older than the stale
-- threshold may take it over (crashed-run recovery).
CREATE TABLE IF NOT EXISTS cron_locks (
  id TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL DEFAULT 0,
  finished_at INTEGER NOT NULL DEFAULT 0
);

-- Per-run stats for the scheduled cache refresh, written by the scheduled()
-- handler (including runs skipped because another run held the lock). The
-- worker keeps only the most recent ~200 rows. Query from the D1 console:
--   SELECT * FROM cron_runs ORDER BY id DESC LIMIT 20;
CREATE TABLE IF NOT EXISTS cron_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  scanned INTEGER NOT NULL DEFAULT 0,
  considered INTEGER NOT NULL DEFAULT 0,
  refreshed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  skipped_lock INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);

-- Announcement board posts (admin-authored, public read).
CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  sub TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at DESC);

-- Community chat messages (signed-in users post, public read, admin/author delete).
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  sub TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER NOT NULL DEFAULT 0,
  parent_id TEXT DEFAULT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  FOREIGN KEY (sub) REFERENCES users(sub) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_chat_created ON chat_messages(created_at DESC);

CREATE TABLE IF NOT EXISTS chat_reactions (
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  sub TEXT NOT NULL,
  emoji TEXT NOT NULL CHECK (emoji IN ('👍','❤️','😂','😮','😢')),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, sub, emoji)
);
CREATE INDEX IF NOT EXISTS idx_chat_reactions_message ON chat_reactions(message_id);

CREATE TABLE IF NOT EXISTS chat_votes (
  message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  sub TEXT NOT NULL,
  vote INTEGER NOT NULL CHECK (vote IN (-1, 1)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY (message_id, sub)
);
CREATE INDEX IF NOT EXISTS idx_chat_votes_message ON chat_votes(message_id);




