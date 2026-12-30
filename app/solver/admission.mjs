const ttl = 90;
const action = "ticang_solve";
const encoder = new TextEncoder();
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
export const digest = async text => hex(await crypto.subtle.digest("SHA-256", encoder.encode(text)));

export function configured(env, url) {
  const mode = env.SOLVE_MODE ?? "public";
  const managedHost = /(^|\.)(workers|pages)\.dev\.?$/.test(url.hostname);
  const admission = mode === "trial"
    ? env.ANDROID_ENABLED === "true" && env.WEB_ENABLED === "false"
    : mode === "public" && !managedHost && /^[a-fA-F0-9]{64}$/.test(env.SOLVE_EDGE_SECRET ?? "");
  return env.SOLVE_ENABLED === "true" && env.DEEPSEEK_API_KEY?.trim() &&
    env.TURNSTILE_SITE_KEY?.trim() && env.TURNSTILE_SECRET_KEY?.trim() &&
    admission &&
    env.SOLVE_RATE_LIMIT?.limit && env.BUDGET?.prepare &&
    url.protocol === "https:" && url.origin === env.SOLVE_ORIGIN;
}

// Negative signals only. Their absence never establishes client identity.
export function markedSubrequest(request) {
  if (request.headers.has("CF-Worker")) return true;
  const ip = request.headers.get("CF-Connecting-IP");
  if (!ip?.includes(":")) return false;
  if (ip.length > 39 || !/^[\da-f:]+$/i.test(ip)) return true;
  try {
    return new URL("https://[" + ip + "]/").hostname === "[2a06:98c0:3600::103]";
  } catch { return true; }
}

export async function visitorKey(request, secret) {
  // Cloudflare supplies these on the directly bound public hostname. Never
  // trust client-selected X-Forwarded-For, cookies or identifiers.
  // Reject marked subrequests too. The zone WAF rule must block them even
  // where CF-Worker is unavailable at this stage of request processing.
  if (markedSubrequest(request)) return null;
  const cf = request.cf;
  const ip = request.headers.get("CF-Connecting-IP");
  if (!cf?.colo || !Number.isInteger(cf.asn) || !ip || ip.length > 39) return null;
  let network = ip;
  if (ip.includes(":")) {
    if (!/^[\da-f:]+$/i.test(ip)) return null;
    try {
      const address = new URL("https://[" + ip + "]/").hostname.slice(1, -1);
      const [left, right] = address.split("::");
      const parts = left ? left.split(":") : [];
      if (right !== undefined) {
        const rest = right ? right.split(":") : [];
        parts.push(...Array(8 - parts.length - rest.length).fill("0"), ...rest);
      }
      network = parts.slice(0, 4).join(":") + "::/64";
    } catch { return null; }
  } else if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) || ip.split(".").some(part => Number(part) > 255)) {
    return null;
  }
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const day = new Date().toISOString().slice(0, 10);
  return hex(await crypto.subtle.sign("HMAC", key, encoder.encode(day + "|" + network)));
}

const sharedTrigger = `EXISTS (SELECT 1 FROM sqlite_master
  WHERE type='trigger' AND name='solve_reserve' AND tbl_name='solve_tickets')`;
const trialTrigger = `EXISTS (SELECT 1 FROM sqlite_master
  WHERE type='trigger' AND name='solve_trial_reserve' AND tbl_name='solve_tickets')`;
const headroom = trial => sharedTrigger + (trial
  ? ` AND EXISTS (SELECT 1 FROM solve_admission) AND ${trialTrigger}
  AND EXISTS (SELECT 1 FROM solve_trials WHERE visitor=? AND revoked=0 AND expires>unixepoch()
    AND used_total<total_limit AND day<=date('now')
    AND CASE WHEN day=date('now') THEN used_today ELSE 0 END<daily_limit)`
  : ` AND EXISTS (SELECT 1 FROM solve_admission
    WHERE COALESCE((SELECT used FROM solve_visitors WHERE visitor=?), 0)<visitor_daily)`);

export async function available(db, trial = false) {
  const guard = trial ? " WHERE " + trialTrigger + " AND " + sharedTrigger : "";
  return Boolean(await db.prepare("SELECT 1 AS open FROM solve_admission" + guard).first());
}

export async function issueTicket(db, visitor, challenge, request, settings, readJson, binding, trial = false) {
  if (!(await db.prepare("SELECT 1 AS open WHERE " + headroom(trial)).bind(visitor).first())) return null;
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
  const response = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
    method: "POST", redirect: "error", signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ secret: settings.TURNSTILE_SECRET_KEY, response: challenge }),
  });
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw new Error("Verification unavailable");
  }
  const result = await readJson(response.body, 8192);
  signal.throwIfAborted();
  const age = Date.now() - Date.parse(result?.challenge_ts);
  if (result?.success !== true || result.hostname !== new URL(settings.SOLVE_ORIGIN).hostname ||
      result.action !== (trial ? "ticang_trial" : binding ? "ticang_android" : action) ||
      (binding && result.cdata !== binding) || !Number.isFinite(age) || age < -10_000 || age > 300_000) return false;
  // Invalid challenges may only consume their own network's allowance.
  if (!(await settings.SOLVE_RATE_LIMIT.limit({ key: "issue:global" })).success) return null;
  const ticket = hex(crypto.getRandomValues(new Uint8Array(32)));
  const [id, challengeId] = await Promise.all([ticketDigest(ticket, binding, trial), digest(challenge)]);
  const inserted = await db.prepare(`INSERT OR IGNORE INTO solve_tickets (digest, challenge_digest, visitor, expires)
    SELECT ?, ?, ?, unixepoch() + ? WHERE ${headroom(trial)}`)
    .bind(id, challengeId, visitor, ttl, visitor).run();
  return inserted.meta.changes === 1 ? ticket : null;
}

// Separate namespaces prevent exchanging a mobile ticket on the web route.
// Never persist a request hash, verifier or clear ticket.
function ticketDigest(ticket, binding, trial) {
  if (!binding) return digest(ticket);
  return digest((trial ? "trial:" : "android:") + ticket + ":" + binding);
}

export async function reserve(db, ticket, visitor, binding, trial = false) {
  // D1 reports trigger writes in meta.changes. RETURNING identifies the
  // directly updated ticket independently of the number of quota writes.
  const result = await db.prepare(`UPDATE solve_tickets SET used=1
    WHERE digest=? AND visitor=? AND expires>unixepoch() AND used=0 AND ${headroom(trial)}
    RETURNING used`).bind(await ticketDigest(ticket, binding, trial), visitor, visitor).first();
  return result?.used === 1;
}

export async function prune(db) {
  // Retain the challenge digest beyond Turnstile's 5-minute replay window.
  await db.prepare("DELETE FROM solve_tickets WHERE expires <= unixepoch() - 360").run();
  await db.prepare("DELETE FROM solve_visitors WHERE day < date('now')").run();
}
