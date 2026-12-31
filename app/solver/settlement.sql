-- Optional, after public-budget.sql. No backfill, approval or price window.
-- A maintainer opens a new window after checking the tariff. An expired
-- window never permits settlement, even if a new one is opened later.
CREATE TABLE IF NOT EXISTS solve_price_windows (
  revision INTEGER PRIMARY KEY AUTOINCREMENT,
  tariff TEXT NOT NULL CHECK (tariff = 'flash-1214-3-12-v1'),
  currency TEXT NOT NULL CHECK (currency IN ('USD','CNY')),
  valid_until INTEGER NOT NULL
) STRICT;

CREATE TRIGGER IF NOT EXISTS solve_validate_window BEFORE INSERT ON solve_price_windows
WHEN NEW.valid_until<>0 AND NEW.valid_until NOT BETWEEN unixepoch()+1 AND unixepoch()+86400
BEGIN
  SELECT RAISE(ABORT, 'invalid price window');
END;

CREATE TRIGGER IF NOT EXISTS solve_no_extension BEFORE UPDATE ON solve_price_windows
WHEN NEW.valid_until<>0 OR NEW.revision<>OLD.revision
BEGIN
  SELECT RAISE(ABORT, 'open a new price window');
END;

CREATE TABLE IF NOT EXISTS solve_receipts (
  reservation TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  reserved_at INTEGER NOT NULL,
  provider_digest TEXT UNIQUE CHECK (length(provider_digest) = 64),
  input_tokens INTEGER CHECK (input_tokens BETWEEN 1 AND 1048576),
  output_tokens INTEGER CHECK (output_tokens BETWEEN 1 AND 1024),
  peak_microusd INTEGER GENERATED ALWAYS AS
    ((3 * input_tokens + 12 * output_tokens + 9) / 10) STORED,
  CHECK ((provider_digest IS NULL) = (input_tokens IS NULL)
     AND (provider_digest IS NULL) = (output_tokens IS NULL))
) STRICT;

-- Only the exact reviewed reservation is eligible. Both AFTER triggers run
-- in the ticket statement; neither depends on the other's execution order.
CREATE TRIGGER IF NOT EXISTS solve_capture AFTER UPDATE OF used ON solve_tickets
WHEN OLD.used=0 AND NEW.used=1
BEGIN
  INSERT INTO solve_receipts (reservation, revision, reserved_at)
  SELECT NEW.digest, w.revision, unixepoch()
  FROM solve_price_windows w JOIN solve_public_policy p ON p.id=1
  WHERE w.revision=(SELECT max(revision) FROM solve_price_windows)
    AND w.valid_until>unixepoch() AND w.valid_until<=unixepoch()+86400
    AND p.approved=1 AND p.reserve_tokens=1049600 AND p.reserve_microusd=315802;
END;

-- Any tariff/reservation change or shutdown invalidates pending reviews.
CREATE TRIGGER IF NOT EXISTS solve_close_window
AFTER UPDATE OF approved, reserve_tokens, reserve_microusd ON solve_public_policy
WHEN OLD.approved<>NEW.approved OR OLD.reserve_tokens<>NEW.reserve_tokens
  OR OLD.reserve_microusd<>NEW.reserve_microusd
BEGIN
  UPDATE solve_price_windows SET valid_until=0 WHERE revision=(SELECT max(revision) FROM solve_price_windows);
END;

-- Admin-only insertion after matching a final provider charge. No HTTP route.
CREATE TABLE IF NOT EXISTS solve_confirmations (
  provider_digest TEXT PRIMARY KEY,
  revision INTEGER NOT NULL,
  input_tokens INTEGER NOT NULL,
  output_tokens INTEGER NOT NULL,
  currency TEXT NOT NULL CHECK (currency IN ('USD','CNY')),
  charged_microunits INTEGER NOT NULL CHECK (charged_microunits>0),
  confirmed_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TRIGGER IF NOT EXISTS solve_no_replay BEFORE INSERT ON solve_confirmations
BEGIN
  SELECT CASE WHEN EXISTS (SELECT 1 FROM solve_confirmations WHERE provider_digest=NEW.provider_digest)
    THEN RAISE(ABORT, 'duplicate confirmation') END;
END;

CREATE TRIGGER IF NOT EXISTS solve_confirm AFTER INSERT ON solve_confirmations
BEGIN
  UPDATE solve_public_policy SET
    tokens_total=tokens_total-(1049600-r.input_tokens-r.output_tokens),
    tokens_today=tokens_today-(1049600-r.input_tokens-r.output_tokens),
    microusd_total=microusd_total-(315802-r.peak_microusd),
    microusd_today=microusd_today-(315802-r.peak_microusd)
  FROM solve_receipts r JOIN solve_price_windows w ON w.revision=r.revision
  WHERE r.provider_digest=NEW.provider_digest AND r.revision=NEW.revision
    AND r.input_tokens=NEW.input_tokens AND r.output_tokens=NEW.output_tokens
    AND NEW.currency=w.currency
    AND NEW.charged_microunits<=CASE w.currency
      WHEN 'USD' THEN r.peak_microusd
      WHEN 'CNY' THEN 2*r.input_tokens + 8*r.output_tokens END
    AND w.revision=(SELECT max(revision) FROM solve_price_windows)
    AND w.valid_until>unixepoch() AND w.tariff='flash-1214-3-12-v1'
    AND date(r.reserved_at,'unixepoch')=date('now')
    AND EXISTS (SELECT 1 FROM solve_budget WHERE id=1 AND valid_until>unixepoch() AND day=date('now'))
    AND solve_public_policy.id=1 AND solve_public_policy.approved=1 AND solve_public_policy.day=date('now')
    AND solve_public_policy.reserve_tokens=1049600 AND solve_public_policy.reserve_microusd=315802
    AND solve_public_policy.tokens_total>=1049600 AND solve_public_policy.tokens_today>=1049600
    AND solve_public_policy.microusd_total>=315802 AND solve_public_policy.microusd_today>=315802;
  SELECT CASE WHEN changes()<>1 THEN RAISE(ABORT, 'ineligible confirmation') END;
END;

CREATE TRIGGER IF NOT EXISTS solve_keep_confirmation BEFORE DELETE ON solve_confirmations
BEGIN
  SELECT RAISE(ABORT, 'immutable confirmation');
END;

CREATE TRIGGER IF NOT EXISTS solve_freeze_confirmation BEFORE UPDATE ON solve_confirmations
BEGIN
  SELECT RAISE(ABORT, 'immutable confirmation');
END;
