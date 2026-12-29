import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { SignJWT, generateKeyPair, exportJWK } from "jose";
import worker from "../solver/worker.mjs";

const origin = "https://ticang.example";
const issuer = "https://test-team.cloudflareaccess.com";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = await exportJWK(publicKey);
const token = await new SignJWT({}).setProtectedHeader({ alg: "RS256" }).setIssuer(issuer)
  .setAudience("test-app").setSubject("example").setExpirationTime("1h").sign(privateKey);
const solved = { status: "solved", answer: " 示例 ", points: " 契约占位 " };
const envelope = content => ({ choices: [{
  finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content) },
}] });

function harness(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../solver/budget.sql", import.meta.url), "utf8"));
  db.exec("UPDATE solve_budget SET valid_until=unixepoch()+300, daily_limit=50, total_limit=50");
  const env = {
    SOLVE_ENABLED: "true", SOLVE_ORIGIN: origin, ACCESS_TEAM: "test-team", ACCESS_AUD: "test-app",
    DEEPSEEK_API_KEY: "mock-only",
    SOLVE_RATE_LIMIT: { limit: async () => ({ success: true }) },
    BUDGET: { prepare: sql => ({ run: async () => ({ meta: db.prepare(sql).run() }) }) },
  };
  const calls = [];
  const mock = { reply: () => Response.json(envelope(solved)) };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === issuer + "/cdn-cgi/access/certs") return Response.json({ keys: [jwk] });
    calls.push({ url, ...init });
    return mock.reply(init);
  });
  function send(body = { prompt: "题目" }, headers = {}, signal) {
    return worker.fetch(new Request(origin + "/api/solve", {
      method: "POST", body: JSON.stringify(body), signal,
      headers: { Origin: origin, "Content-Type": "application/json", "Cf-Access-Jwt-Assertion": token, ...headers },
    }), env);
  }
  return { send, env, db, calls, mock };
}

test("disabled, missing authorization, invalid access and limits fail before inference", async t => {
  const { send, env, calls } = harness(t);
  for (const key of Object.keys(env)) {
    const value = env[key];
    delete env[key];
    assert.equal((await send()).status, 503);
    env[key] = value;
  }
  for (const assertion of ["", "invalid", token + "x"]) {
    assert.equal((await send(undefined, { "Cf-Access-Jwt-Assertion": assertion })).status, 403);
  }
  assert.equal((await send(undefined, { Origin: "https://other.example" })).status, 403);
  env.ACCESS_AUD = "different-app";
  assert.equal((await send()).status, 403);
  env.ACCESS_AUD = "test-app";
  for (const extra of [{ note: "private" }, { image: "https://example.com" },
    { image: "data:image/png;base64,AAAA" }, { image: "data:image/jpeg;base64,AAAA" },
    { prompt: "字".repeat(4001) }]) {
    assert.equal((await send({ prompt: "题目", ...extra })).status, 400);
  }
  assert.equal((await send({ prompt: "字".repeat(250000) })).status, 413);
  env.SOLVE_RATE_LIMIT.limit = async () => ({ success: false });
  assert.equal((await send()).status, 429);
  assert.equal(calls.length, 0);
});

test("DeepSeek mock receives only allowed fields and strict JSON results are normalized", async t => {
  const { send, mock, calls } = harness(t);
  const response = await send({ prompt: " 题目 " });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { status: "solved", answer: "示例", points: "契约占位" });
  const call = calls[0];
  assert.equal(call.url, "https://api.deepseek.com/chat/completions");
  assert.equal(call.headers.Authorization, "Bearer mock-only");
  assert.equal(call.redirect, "error");
  const body = JSON.parse(call.body);
  assert.equal(body.model, "deepseek-flash");
  assert.deepEqual(body.messages[1].content, [{ type: "text", text: "题目" }]);
  assert.equal(body.response_format.type, "json_object");
  assert.equal(body.max_tokens, 1024);
  mock.reply = () => Response.json(envelope({ status: "uncertain" }));
  assert.deepEqual(await (await send()).json(), { status: "uncertain" });
  for (const invalid of [{ status: "uncertain", answer: "guess" }, { ...solved, extra: 1 },
    { ...solved, answer: "" }, { ...solved, points: "x".repeat(1001) }, null, "x".repeat(33000)]) {
    mock.reply = () => Response.json(envelope(invalid));
    assert.equal((await send()).status, 502);
  }
  const truncated = envelope(solved);
  truncated.choices[0].finish_reason = "length";
  mock.reply = () => Response.json(truncated);
  assert.equal((await send()).status, 502);
  mock.reply = () => new Response("invalid json", { headers: { "Content-Type": "application/json" } });
  assert.equal((await send()).status, 502);
  mock.reply = () => new Response(null, { status: 402 });
  assert.equal((await send()).status, 502);
  mock.reply = () => { throw new Error("offline"); };
  assert.equal((await send()).status, 502);
});

test("concurrent requests share atomic daily, lifetime and expiring SQLite reservations", async t => {
  const { send, db, calls } = harness(t);
  db.exec("UPDATE solve_budget SET daily_limit=2, total_limit=3");
  const burst = () => Promise.all(Array.from({ length: 8 }, async () => (await send()).status));
  assert.deepEqual((await burst()).sort(), [200, 200, 429, 429, 429, 429, 429, 429]);
  db.exec("UPDATE solve_budget SET day=date('now','-1 day')");
  assert.deepEqual((await burst()).sort(), [200, 429, 429, 429, 429, 429, 429, 429]);
  db.exec("UPDATE solve_budget SET total_limit=5, valid_until=unixepoch()-1");
  assert.equal((await send()).status, 429);
  db.exec("DROP TABLE solve_budget");
  assert.equal((await send()).status, 503);
  assert.equal(calls.length, 3);
});

test("cancellation and timeout propagate to the mocked model without retry", async t => {
  const { send, mock, calls } = harness(t);
  const controller = new AbortController();
  const started = Promise.withResolvers();
  mock.reply = ({ signal }) => new Promise((_, reject) => {
    started.resolve();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const result = send(undefined, {}, controller.signal);
  await started.promise;
  controller.abort();
  assert.equal((await result).status, 499);
  const original = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", ms => original(ms === 20000 ? 10 : ms));
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  assert.equal((await send()).status, 504);
  assert.equal(calls.length, 2);
});
