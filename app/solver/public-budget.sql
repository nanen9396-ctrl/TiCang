-- Apply after budget.sql, including on upgrades. The old counters stay intact.
CREATE TABLE IF NOT EXISTS solve_public_policy (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  approved INTEGER NOT NULL DEFAULT 0 CHECK (approved IN (0,1)),
  visitor_daily INTEGER NOT NULL DEFAULT 0 CHECK (visitor_daily BETWEEN 0 AND 100),
  reserve_tokens INTEGER NOT NULL DEFAULT 0,
  reserve_microusd INTEGER NOT NULL DEFAULT 0,
  daily_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  daily_microusd INTEGER NOT NULL DEFAULT 0,
  total_microusd INTEGER NOT NULL DEFAULT 0,
  day TEXT NOT NULL DEFAULT '',
  tokens_today INTEGER NOT NULL DEFAULT 0,
  tokens_total INTEGER NOT NULL DEFAULT 0,
  microusd_today INTEGER NOT NULL DEFAULT 0,
  microusd_total INTEGER NOT NULL DEFAULT 0
) STRICT;
-- The previous request-only ledger has no usage receipts. Charge its
-- reservations at the conservative Flash floors once, preserving its UTC day.
INSERT OR IGNORE INTO solve_public_policy (
  id, day, tokens_today, tokens_total, microusd_today, microusd_total
)
SELECT id, day, used_today * 1049600, used_total * 1049600,
       used_today * 315802, used_total * 315802
FROM solve_budget WHERE id = 1;

CREATE TABLE IF NOT EXISTS solve_tickets (
  digest TEXT PRIMARY KEY,
  challenge_digest TEXT NOT NULL UNIQUE,
  visitor TEXT NOT NULL,
  expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0 CHECK (used IN (0,1))
) STRICT;
CREATE INDEX IF NOT EXISTS solve_tickets_expires ON solve_tickets(expires);

CREATE TABLE IF NOT EXISTS solve_visitors (
  visitor TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  used INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS solve_visitors_day ON solve_visitors(day);

-- Request, token and fee headroom must all cover another reservation.
-- Floors cover the reviewed Flash 1 Mi-token context + 1024 output and
-- cache-miss peak pricing. Operators must re-verify and reserve more if needed.
CREATE VIEW IF NOT EXISTS solve_admission AS
SELECT p.visitor_daily, p.reserve_tokens, p.reserve_microusd
FROM solve_public_policy p JOIN solve_budget b USING (id)
WHERE p.id = 1 AND p.approved = 1 AND b.valid_until > unixepoch()
  AND p.visitor_daily > 0
  AND p.reserve_tokens >= 1049600 AND p.reserve_microusd >= 315802
  AND b.day <= date('now') AND p.day <= date('now')
  AND b.used_total < b.total_limit
  AND CASE WHEN b.day = date('now') THEN b.used_today ELSE 0 END < b.daily_limit
  AND p.tokens_total <= p.total_tokens - p.reserve_tokens
  AND p.microusd_total <= p.total_microusd - p.reserve_microusd
  AND CASE WHEN p.day = date('now') THEN p.tokens_today ELSE 0 END <= p.daily_tokens - p.reserve_tokens
  AND CASE WHEN p.day = date('now') THEN p.microusd_today ELSE 0 END <= p.daily_microusd - p.reserve_microusd;

-- The guarded UPDATE of a ticket and all quota increments share one SQLite
-- statement transaction. A competing writer cannot reuse the last reservation.
CREATE TRIGGER IF NOT EXISTS solve_reserve AFTER UPDATE OF used ON solve_tickets
WHEN OLD.used = 0 AND NEW.used = 1
BEGIN
  UPDATE solve_budget SET
    used_today = CASE WHEN day = date('now') THEN used_today + 1 ELSE 1 END,
    used_total = used_total + 1, day = date('now')
  WHERE id = 1;
  UPDATE solve_public_policy SET
    tokens_today = (CASE WHEN day = date('now') THEN tokens_today ELSE 0 END) + reserve_tokens,
    microusd_today = (CASE WHEN day = date('now') THEN microusd_today ELSE 0 END) + reserve_microusd,
    tokens_total = tokens_total + reserve_tokens,
    microusd_total = microusd_total + reserve_microusd, day = date('now')
  WHERE id = 1;
  INSERT INTO solve_visitors (visitor, day, used) VALUES (NEW.visitor, date('now'), 1)
  ON CONFLICT(visitor) DO UPDATE SET used = used + 1;
END;
