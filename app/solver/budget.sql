-- One shared counter. Reapplying the migration never resets usage.
CREATE TABLE IF NOT EXISTS solve_budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  valid_until INTEGER NOT NULL DEFAULT 0,
  daily_limit INTEGER NOT NULL DEFAULT 0,
  total_limit INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL DEFAULT '',
  used_today INTEGER NOT NULL DEFAULT 0,
  used_total INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT OR IGNORE INTO solve_budget (id) VALUES (1);
