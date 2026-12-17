ALTER TABLE runs ADD COLUMN fixture INTEGER NOT NULL DEFAULT 0;

CREATE INDEX idx_runs_fixture_created ON runs (fixture, created_at DESC);
