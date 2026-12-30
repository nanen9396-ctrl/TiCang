import { digest } from "./admission.mjs";

const count = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;
const only = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).every(key => keys.includes(key));

// Only the direct, non-streaming Flash response can supply these fields.
// A response reports tokens, not the final charge or the billing currency.
export async function recordUsage(db, reservation, data, signal) {
  if (data.model !== "deepseek-flash" || data.object !== "chat.completion" ||
      typeof data.id !== "string" || !/^[a-zA-Z0-9_-]{16,128}$/.test(data.id) ||
      !Number.isSafeInteger(data.created) || data.choices[0].index !== 0) return;
  const usage = data.usage;
  if (!only(usage, ["prompt_tokens", "completion_tokens", "total_tokens", "prompt_cache_hit_tokens",
    "prompt_cache_miss_tokens", "prompt_tokens_details", "completion_tokens_details"])) return;
  const { prompt_tokens: input, completion_tokens: output, prompt_cache_hit_tokens: hits,
    prompt_cache_miss_tokens: misses, prompt_tokens_details: prompt, completion_tokens_details: details } = usage;
  if (!count(input, 1048576) || !input || !count(output, 1024) || !output ||
      usage.total_tokens !== input + output || !count(hits, input) || !count(misses, input) ||
      hits + misses !== input || !only(prompt, ["cached_tokens"]) || prompt.cached_tokens !== hits) return;
  if (details !== undefined) {
    if (!only(details, ["reasoning_tokens", "safety_tokens"]) ||
        !Object.values(details).every(n => count(n, output)) ||
        (details.reasoning_tokens ?? 0) + (details.safety_tokens ?? 0) > output) return;
  }
  const provider = await digest(data.id);
  signal.throwIfAborted();
  await db.prepare(`UPDATE solve_receipts SET provider_digest=?, input_tokens=?, output_tokens=?
    WHERE reservation=? AND provider_digest IS NULL
      AND ? BETWEEN reserved_at-10 AND unixepoch()+10
      AND unixepoch() BETWEEN reserved_at AND reserved_at+20
      AND date(reserved_at,'unixepoch')=date('now')
      AND revision=(SELECT max(revision) FROM solve_price_windows)
      AND EXISTS (SELECT 1 FROM solve_price_windows w
        WHERE w.revision=solve_receipts.revision AND w.valid_until>unixepoch())`)
    .bind(provider, input, output, reservation, data.created).run();
}
