const route = "/api/solve";
const maxBytes = 16_384;
const upstreamTimeout = 12_000;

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

function config(env) {
  if (env.SOLVE_ENABLED !== "true" || !env.SOLVE_TOKEN?.trim() || !env.SOLVE_RATE_LIMIT?.limit) return null;
  try {
    const url = new URL(env.SOLVE_UPSTREAM);
    const app = new URL(env.SOLVE_ORIGIN);
    if (url.protocol !== "https:" || url.username || url.password || url.hash ||
        app.protocol !== "https:" || app.origin !== env.SOLVE_ORIGIN) return null;
    return { url, origin: app.origin };
  } catch { return null; }
}

function okText(value, limit) {
  return typeof value === "string" && !!value.trim() && value.length <= limit;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== route) return json({ error: "not_found" }, 404);
    const settings = config(env);
    if (!settings || url.origin !== settings.origin) return json({ enabled: false }, 503);
    if (request.method === "GET") return json({ enabled: true });
    if (request.method !== "POST") return json({ error: "method" }, 405);
    if (request.headers.get("Origin") !== settings.origin) return json({ error: "origin" }, 403);
    if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
      return json({ error: "content_type" }, 415);
    }
    let prompt;
    try {
      const body = await readJson(request.body, maxBytes);
      if (!body || Object.keys(body).length !== 1 || !okText(body.prompt, 4000)) {
        return json({ error: "invalid_question" }, 400);
      }
      prompt = body.prompt.trim();
    } catch (error) {
      return json({ error: "invalid_question" }, error instanceof RangeError ? 413 : 400);
    }
    try {
      // One shared budget per Cloudflare location, independent of request-supplied identity.
      if (!(await env.SOLVE_RATE_LIMIT.limit({ key: "solve" })).success) {
        return json({ error: "rate_limit" }, 429);
      }
    } catch { return json({ error: "unavailable" }, 503); }
    const timeout = AbortSignal.timeout(upstreamTimeout);
    try {
      const response = await fetch(settings.url, {
        method: "POST", redirect: "error",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + env.SOLVE_TOKEN },
        body: JSON.stringify({ prompt }),
        signal: AbortSignal.any([request.signal, timeout]),
      });
      if (!response.ok) return json({ error: "upstream" }, 502);
      const result = await readJson(response.body, maxBytes);
      if (result?.status === "uncertain") return json({ status: "uncertain" });
      if (result?.status !== "solved" || !okText(result.answer, 800) || !okText(result.points, 1000)) {
        return json({ error: "upstream" }, 502);
      }
      return json({ status: "solved", answer: result.answer.trim(), points: result.points.trim() });
    } catch {
      return json({ error: timeout.aborted ? "timeout" : "upstream" }, timeout.aborted ? 504 : 502);
    }
  },
};
