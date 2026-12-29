import { createRemoteJWKSet, jwtVerify } from "jose";
import { cleanJpeg } from "../src/solve-image.ts";
import { completion, solution } from "./deepseek.mjs";

const route = "/api/solve";
const maxBytes = 720_000;
const upstreamTimeout = 20_000;

const json = (body, status = 200) => Response.json(body, {
  status, headers: { "Cache-Control": "no-store" },
});

async function readJson(stream, limit) {
  if (!stream) throw new Error("No body");
  const reader = stream.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let remaining = limit;
  let text = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      remaining -= value.byteLength;
      if (remaining < 0) throw new RangeError("Body too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

const reserve = `UPDATE solve_budget
  SET used_total = used_total + 1,
      used_today = CASE WHEN day = date('now') THEN used_today + 1 ELSE 1 END,
      day = date('now')
  WHERE id = 1 AND valid_until > unixepoch()
    AND daily_limit > 0 AND used_total < total_limit
    AND (day < date('now') OR (day = date('now') AND used_today < daily_limit))`;

function configured(env, url) {
  return env.SOLVE_ENABLED === "true" && env.DEEPSEEK_API_KEY?.trim() &&
    env.SOLVE_RATE_LIMIT?.limit && env.BUDGET?.prepare &&
    /^[a-z0-9-]+$/.test(env.ACCESS_TEAM ?? "") && env.ACCESS_AUD?.trim() &&
    url.protocol === "https:" && url.origin === env.SOLVE_ORIGIN;
}

async function authorized(request, env) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return false;
  const issuer = "https://" + env.ACCESS_TEAM + ".cloudflareaccess.com";
  const keys = createRemoteJWKSet(new URL(issuer + "/cdn-cgi/access/certs"), { timeoutDuration: 3000 });
  try {
    await jwtVerify(token, keys, {
      issuer, audience: env.ACCESS_AUD, algorithms: ["RS256"], requiredClaims: ["exp", "sub"],
    });
    return true;
  } catch { return false; }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== route) return json({ error: "not_found" }, 404);
    if (!configured(env, url)) return json({ enabled: false }, 503);
    if (request.method !== "POST") return json({ error: "method" }, 405);
    if (request.headers.get("Origin") !== env.SOLVE_ORIGIN || !(await authorized(request, env))) {
      return json({ error: "access" }, 403);
    }
    if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
      return json({ error: "content_type" }, 415);
    }
    let prompt, image;
    try {
      const body = await readJson(request.body, maxBytes);
      if (typeof body?.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 4000 ||
          Object.keys(body).some(key => key !== "prompt" && key !== "image")) {
        return json({ error: "invalid_question" }, 400);
      }
      prompt = body.prompt.trim();
      if ("image" in body) image = cleanJpeg(body.image);
    } catch (error) {
      return json({ error: "invalid_question" }, error instanceof RangeError ? 413 : 400);
    }
    try {
      if (request.signal.aborted) return json({ error: "cancelled" }, 499);
      if (!(await env.SOLVE_RATE_LIMIT.limit({ key: "solve" })).success) {
        return json({ error: "rate_limit" }, 429);
      }
      // Single conditional write at the D1 primary, including concurrent regions.
      // Never refund a reservation: a disconnected upstream can still bill.
      const result = await env.BUDGET.prepare(reserve).run();
      if (result.meta.changes !== 1) return json({ error: "budget" }, 429);
    } catch { return json({ error: "unavailable" }, 503); }

    const timeout = AbortSignal.timeout(upstreamTimeout);
    const signal = AbortSignal.any([request.signal, timeout]);
    try {
      signal.throwIfAborted();
      const response = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST", redirect: "error", signal,
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.DEEPSEEK_API_KEY },
        body: JSON.stringify(completion(prompt, image)),
      });
      if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "application/json") {
        void response.body?.cancel();
        return json({ error: "upstream" }, 502);
      }
      const result = solution(await readJson(response.body, 32_768));
      signal.throwIfAborted();
      return result ? json(result) : json({ error: "upstream" }, 502);
    } catch {
      if (request.signal.aborted) return json({ error: "cancelled" }, 499);
      return json({ error: timeout.aborted ? "timeout" : "upstream" }, timeout.aborted ? 504 : 502);
    }
  },
};
