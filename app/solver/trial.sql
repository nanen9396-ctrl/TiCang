-- Apply after public-budget.sql. No invitations or approvals are created.
CREATE TABLE IF NOT EXISTS solve_trials (
  code_digest TEXT PRIMARY KEY CHECK (length(code_digest) = 64),
  visitor TEXT UNIQUE CHECK (substr(visitor, 1, 6) = 'trial:' AND length(visitor) = 70),
  expires INTEGER NOT NULL,
  revoked INTEGER NOT NULL DEFAULT 0 CHECK (revoked IN (0, 1)),
  daily_limit INTEGER NOT NULL CHECK (daily_limit > 0),
  total_limit INTEGER NOT NULL CHECK (total_limit >= daily_limit),
  day TEXT NOT NULL DEFAULT '',
  used_today INTEGER NOT NULL DEFAULT 0,
  used_total INTEGER NOT NULL DEFAULT 0
) STRICT;

-- The existing solve_reserve trigger charges the shared budgets in the same
-- UPDATE transaction. If this update fails, neither the ticket nor the shared
-- budgets can be consumed.
CREATE TRIGGER IF NOT EXISTS solve_trial_reserve BEFORE UPDATE OF used ON solve_tickets
WHEN OLD.used = 0 AND NEW.used = 1 AND substr(NEW.visitor, 1, 6) = 'trial:'
BEGIN
  UPDATE solve_trials SET
    used_today = CASE WHEN day = date('now') THEN used_today + 1 ELSE 1 END,
    used_total = used_total + 1, day = date('now')
  WHERE visitor = NEW.visitor AND revoked = 0 AND expires > unixepoch()
    AND used_total < total_limit AND day <= date('now')
    AND CASE WHEN day = date('now') THEN used_today ELSE 0 END < daily_limit;
  SELECT CASE WHEN changes() <> 1 THEN RAISE(ABORT, 'trial admission') END;
END;
