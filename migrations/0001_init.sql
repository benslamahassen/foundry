CREATE TABLE runs (
  id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  status TEXT NOT NULL,
  title TEXT NOT NULL,
  provider TEXT NOT NULL,
  mode TEXT NOT NULL,
  state_json TEXT NOT NULL,
  error TEXT
);

CREATE INDEX idx_runs_created_at ON runs (created_at DESC);
