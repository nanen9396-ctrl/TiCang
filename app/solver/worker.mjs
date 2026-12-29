import { androidCors, challengePage, isAndroid } from "./android.mjs";
import { digest, available, configured, issueTicket, prune, reserve, visitorKey } from "./admission.mjs";
import { cleanJpeg } from "../src/solve-image.ts";
import { completion, solution } from "./deepseek.mjs";

const route = "/api/solve";
const status = route + "/status";
const ticketRoute = route + "/ticket";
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

export default {
  async scheduled(_event, env) {
    if (env.BUDGET) await prune(env.BUDGET);
  },

  async fetch(request, env) {
    const url = new URL(request.url);
    const check = url.pathname === route + "/android-check";
    if (!check && ![route, status, ticketRoute].includes(url.pathname)) return json({ error: "not_found" }, 404);
    if (!configured(env, url)) return json({ enabled: false }, 503);
    const android = isAndroid(request);
    if (check || android) {
      if (env.ANDROID_ENABLED !== "true") return json({ enabled: false }, 403);
      if (check) return request.method === "GET" ? challengePage(env.TURNSTILE_SITE_KEY) : json({}, 405);
      if (request.method === "OPTIONS") return androidCors(new Response(null, { status: 204 }));
      return androidCors(await handle(request, env, url, true));
    }
    if (env.WEB_ENABLED !== "true") return json({ enabled: false }, 503);
    return handle(request, env, url, false);
  },
};

async function handle(request, env, url, android) {
  if (url.pathname === status) {
    if (request.method !== "GET") return json({ error: "method" }, 405);
    try {
      return await available(env.BUDGET)
        ? json({ enabled: true, siteKey: env.TURNSTILE_SITE_KEY }) : json({ enabled: false });
    } catch { return json({ enabled: false }, 503); }
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  if (!android && request.headers.get("Origin") !== env.SOLVE_ORIGIN) return json({ error: "origin" }, 403);
  if (request.headers.get("Content-Type")?.split(";")[0]?.trim() !== "application/json") {
    return json({ error: "content_type" }, 415);
  }
  const issue = url.pathname === ticketRoute;
  const ticket = request.headers.get("Authorization")?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!issue && !ticket) return json({ error: "ticket" }, 403);

  let visitor;
  try {
    visitor = await visitorKey(request, env.SOLVE_EDGE_SECRET);
    if (!visitor) return json({ error: "edge" }, 403);
    const group = issue ? "issue" : "solve";
    if (!(await env.SOLVE_RATE_LIMIT.limit({ key: group + ":" + visitor })).success) {
      return json({ error: "rate_limit" }, 429);
    }
  } catch { return json({ error: "unavailable" }, 503); }

  let body, prompt, image, binding;
  try {
    body = await readJson(request.body, issue ? 2400 : maxBytes);
    if (issue) {
      if (typeof body?.challenge !== "string" || !body.challenge || body.challenge.length > 2048 ||
          Object.keys(body).length !== (android ? 2 : 1)) return json({ error: "invalid_challenge" }, 400);
      if (android) {
        if (typeof body.binding !== "string" || !/^[a-f0-9]{64}$/.test(body.binding)) return json({ error: "binding" }, 403);
        binding = body.binding;
      }
    } else {
      if (typeof body?.prompt !== "string" || !body.prompt.trim() || body.prompt.length > 4000 ||
          Object.keys(body).some(key => key !== "prompt" && key !== "image")) {
        return json({ error: "invalid_question" }, 400);
      }
      prompt = body.prompt.trim();
      if ("image" in body) image = cleanJpeg(body.image);
      if (android) {
        const verifier = request.headers.get("X-Ticang-Verifier");
        if (!verifier || !/^[a-f0-9]{64}$/.test(verifier)) return json({ error: "binding" }, 403);
        binding = await digest(JSON.stringify([verifier, prompt, image]));
      }
    }
  } catch (error) {
    return json({ error: "invalid_request" }, error instanceof RangeError ? 413 : 400);
  }
  try {
    if (request.signal.aborted) return json({ error: "cancelled" }, 499);
    if (issue) {
      const credential = await issueTicket(env.BUDGET, visitor, body.challenge, request, env, readJson, binding);
      if (credential === false) return json({ error: "challenge" }, 403);
      return credential ? json({ ticket: credential }) : json({ error: "limited" }, 429);
    }
    if (!(await reserve(env.BUDGET, ticket, visitor, binding))) return json({ error: "limited" }, 429);
  } catch {
    return request.signal.aborted ? json({ error: "cancelled" }, 499) : json({ error: "unavailable" }, 503);
  }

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
}
