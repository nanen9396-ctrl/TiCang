import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../solver/worker.mjs";

const origin = "https://ticang.example";
const ip = "192.0.2.123";
const solved = { status: "solved", answer: " 示例 ", points: " 契约占位 " };
const envelope = content => ({ choices: [{
  finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content) },
}] });
const verification = () => ({
  success: true, hostname: "ticang.example", action: "ticang_solve", challenge_ts: new Date().toISOString(),
});

function harness(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of ["budget.sql", "public-budget.sql"]) {
    db.exec(readFileSync(new URL("../solver/" + file, import.meta.url), "utf8"));
  }
  db.exec(`UPDATE solve_budget SET valid_until=unixepoch()+300, daily_limit=100, total_limit=100;
    UPDATE solve_public_policy SET approved=1, visitor_daily=90, reserve_tokens=1049600,
      reserve_microusd=315802, daily_tokens=200000000, total_tokens=200000000,
      daily_microusd=40000000, total_microusd=40000000;`);
  const keys = [];
  const env = {
    WEB_ENABLED: "true", SOLVE_ENABLED: "true", SOLVE_ORIGIN: origin, DEEPSEEK_API_KEY: "model-secret-test",
    TURNSTILE_SITE_KEY: "public-test-key", TURNSTILE_SECRET_KEY: "turnstile-secret-test",
    SOLVE_EDGE_SECRET: "01".repeat(32),
    SOLVE_RATE_LIMIT: { limit: async ({ key }) => { keys.push(key); return { success: true }; } },
    BUDGET: { prepare: sql => {
      const statement = db.prepare(sql);
      const bind = (...args) => ({
        run: async () => ({ meta: statement.run(...args) }), first: async () => statement.get(...args),
      });
      return { bind, ...bind() };
    } },
  };
  const calls = [], checks = [];
  const mock = { reply: () => Response.json(envelope(solved)), verify: () => Response.json(verification()) };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
      checks.push(JSON.parse(init.body));
      return mock.verify();
    }
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    calls.push({ url, ...init });
    return mock.reply(init);
  });
  function request(path, body, { ticket, edge = true, address = ip, signal, headers = {} } = {}) {
    const req = new Request(origin + "/api/solve" + path, body === undefined ? {} : {
      method: "POST", body: JSON.stringify(body), signal,
      headers: {
        Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": address,
        "X-Forwarded-For": "198.51.100.42", ...(ticket && { Authorization: "Bearer " + ticket }), ...headers,
      },
    });
    if (edge) Object.defineProperty(req, "cf", { value: { colo: "SJC", asn: 1234 } });
    return worker.fetch(req, env);
  }
  let counter = 0;
  const issue = (options, body = { challenge: "challenge-" + ++counter }) => request("/ticket", body, options);
  async function ticket(options) {
    const response = await issue(options);
    assert.equal(response.status, 200);
    return (await response.json()).ticket;
  }
  const send = (credential, body = { prompt: "合成题" }, options) => request("", body, { ...options, ticket: credential });
  const solve = async body => send(await ticket(), body);
  return { db, env, request, issue, ticket, send, solve, calls, checks, keys, mock };
}

test("default off, missing config, edge and cookie/origin forgery cannot admit requests", async t => {
  const { request, issue, env, send, calls, checks, keys } = harness(t);
  assert.deepEqual(await (await request("/status")).json(), { enabled: true, siteKey: "public-test-key" });
  for (const key of Object.keys(env)) {
    const value = env[key];
    delete env[key];
    assert.equal((await issue()).status, 503);
    env[key] = value;
  }
  assert.equal((await issue({ headers: { Origin: "https://other.example" } })).status, 403);
  assert.equal((await issue({ headers: { "CF-Worker": "ticang.example" } })).status, 403);
  for (const options of [{edge: false}, {address: ""}, {address: "1:::2"}, {address: "256.0.0.1"},
    {address: "2a06:98c0:3600:0:0:0:0:103"}, {address: "192.0.2.1, 198.51.100.1"}]) {
    assert.equal((await issue(options)).status, 403);
  }
  assert.equal((await send(undefined, undefined, { headers: { Cookie: "auth=something" } })).status, 403);
  env.SOLVE_RATE_LIMIT.limit = async () => ({ success: false });
  assert.equal((await issue()).status, 429);
  assert.deepEqual([calls.length, checks.length, keys.length], [0, 0, 0]);
});

test("Turnstile validates strictly and replay cannot mint another ticket", async t => {
  const { issue, calls, checks, mock } = harness(t);
  for (const challenge of ["", "x".repeat(2049), null]) assert.equal((await issue({}, { challenge })).status, 400);
  for (const overrides of [{success: false}, {hostname: "other.example"}, {action: "other"},
    {challenge_ts: null}, {challenge_ts: new Date(Date.now()-310000).toISOString()}]) {
    mock.verify = () => Response.json({ ...verification(), ...overrides });
    assert.equal((await issue()).status, 403);
  }
  mock.verify = () => new Response(null, {status: 503});
  assert.equal((await issue()).status, 503);
  mock.verify = () => Response.json(verification());
  const responses = await Promise.all(Array.from({length: 6}, () => issue({}, { challenge: "single-challenge" })));
  assert.equal(responses.filter(r => r.ok).length, 1);
  assert.deepEqual(checks.at(-1), { secret: "turnstile-secret-test", response: "single-challenge" });
  assert.equal(calls.length, 0);
});

test("ticket is scoped, expires, and allows only one concurrent reservation", async t => {
  const { db, ticket, send, calls, keys } = harness(t);
  const credential = await ticket();
  assert.equal((await send(credential, undefined, {headers: {"CF-Worker": "ticang.example"}})).status, 403);
  assert.equal((await send("f".repeat(64))).status, 429);
  assert.equal((await send(credential, undefined, {address:"192.0.2.45"})).status, 429);
  assert.equal((await send(credential, undefined, {edge:false})).status, 403);
  const statuses = await Promise.all(Array.from({length: 10}, () => send(credential)));
  assert.equal(statuses.filter(r => r.ok).length, 1);
  assert.equal(statuses.filter(r => r.status === 429).length, 9);
  const expired = await ticket();
  db.exec("UPDATE solve_tickets SET expires=unixepoch()-1 WHERE used=0");
  assert.equal((await send(expired)).status, 429);
  const persisted = JSON.stringify(db.prepare("SELECT * FROM solve_tickets").all()) +
    JSON.stringify(db.prepare("SELECT * FROM solve_visitors").all()) + keys.join();
  for (const sensitive of [credential, expired, ip, "198.51.100.42", "challenge-", "合成题", "secret-test"]) {
    assert.ok(!persisted.includes(sensitive));
  }
  assert.equal(calls.length, 1);
});

test("separate networks have separate quota, IPv6 /64 and new tickets share a quota", async t => {
  const { db, ticket, send, issue, calls } = harness(t);
  db.exec("UPDATE solve_public_policy SET visitor_daily=1");
  const first = { address: "2001:db8:aaaa::12" };
  const same = { address: "2001:db8:aaaa:0:123::aaaa" };
  const other = { address: "2001:db8:aaaa:1::123" };
  const credential = await ticket(first);
  const second = await ticket(same);
  assert.equal((await send(credential, undefined, same)).status, 200);
  assert.equal((await send(second, undefined, first)).status, 429);
  assert.equal((await issue(same)).status, 429);
  assert.equal((await send(await ticket(other), undefined, other)).status, 200);
  assert.equal(calls.length, 2);
});

test("competing visitors share global request, token, fee, expiry and approval limits", async t => {
  const { db, ticket, send, issue, request, calls } = harness(t);
  const [a,b,c,d] = await Promise.all(Array.from({length: 4}, () => ticket()));
  db.exec("UPDATE solve_budget SET daily_limit=2, total_limit=3");
  const replies = await Promise.all([a,b,c,d].map(id => send(id)));
  assert.equal(replies.filter(r => r.ok).length, 2);
  assert.equal((await issue()).status, 429);
  db.exec("UPDATE solve_budget SET day=date('now','-1 day')");
  const [e,f] = await Promise.all([ticket(), ticket()]);
  assert.equal((await send(e)).status, 200);
  assert.equal((await send(f)).status, 429);
  for (const [disable, restore] of [
    ["UPDATE solve_budget SET valid_until=unixepoch()-1", "UPDATE solve_budget SET valid_until=unixepoch()+300"],
    ["UPDATE solve_public_policy SET approved=0", "UPDATE solve_public_policy SET approved=1"],
    ["UPDATE solve_public_policy SET daily_tokens=tokens_today", "UPDATE solve_public_policy SET daily_tokens=200000000"],
    ["UPDATE solve_public_policy SET total_tokens=tokens_total", "UPDATE solve_public_policy SET total_tokens=200000000"],
    ["UPDATE solve_public_policy SET daily_microusd=microusd_today", "UPDATE solve_public_policy SET daily_microusd=40000000"],
    ["UPDATE solve_public_policy SET total_microusd=microusd_total", "UPDATE solve_public_policy SET total_microusd=40000000"],
    ["UPDATE solve_public_policy SET reserve_microusd=1", "UPDATE solve_public_policy SET reserve_microusd=315802"],
    ["UPDATE solve_public_policy SET reserve_tokens=1", "UPDATE solve_public_policy SET reserve_tokens=1049600"],
  ]) {
    db.exec("UPDATE solve_budget SET total_limit=5");
    db.exec(disable);
    assert.equal((await send(f)).status, 429);
    assert.deepEqual(await (await request("/status")).json(), { enabled: false });
    db.exec(restore);
  }
  assert.equal(calls.length, 3);
  assert.deepEqual(Object.values(db.prepare("SELECT used_total FROM solve_budget").get()), [3]);
  assert.deepEqual(Object.values(db.prepare("SELECT tokens_total, microusd_total FROM solve_public_policy").get()), [3148800, 947406]);
  db.exec("UPDATE solve_tickets SET expires=unixepoch()-370; UPDATE solve_visitors SET day=date('now','-1 day')");
  await worker.scheduled({}, {BUDGET: harnessBinding(db)});
  assert.equal(db.prepare("SELECT count(*) AS n FROM solve_visitors").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) AS n FROM solve_tickets").get().n, 0);
});

function harnessBinding(db) {
  return { prepare: sql => ({ run: async () => db.prepare(sql).run() }) };
}

test("input constraints and strict model response stay within the contract", async t => {
  const { ticket, send, solve, mock, calls } = harness(t);
  const credential = await ticket();
  for (const extra of [{ note: "private" }, { image: "https://example.com" },
    { image: "data:image/png;base64,AAAA" }, { image: "data:image/jpeg;base64,AAAA" },
    { prompt: "字".repeat(4001) }]) {
    assert.equal((await send(credential, { prompt: "题目", ...extra })).status, 400);
  }
  assert.equal((await send(credential, { prompt: "字".repeat(250000) })).status, 413);
  assert.equal(calls.length, 0);
  const response = await send(credential, { prompt: " 题目 " });
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { status: "solved", answer: "示例", points: "契约占位" });
  const call = calls[0];
  assert.equal(call.headers.Authorization, "Bearer model-secret-test");
  assert.equal(call.redirect, "error");
  const body = JSON.parse(call.body);
  assert.equal(body.model, "deepseek-flash");
  assert.deepEqual(body.messages[1].content, [{ type: "text", text: "题目" }]);
  assert.equal(body.response_format.type, "json_object");
  assert.equal(body.max_tokens, 1024);
  mock.reply = () => Response.json(envelope({ status: "uncertain" }));
  assert.deepEqual(await (await solve()).json(), { status: "uncertain" });
  for (const invalid of [{ status: "uncertain", answer: "guess" }, { ...solved, extra: 1 },
    { ...solved, answer: "" }, { ...solved, points: "x".repeat(1001) }, null, "x".repeat(33000)]) {
    mock.reply = () => Response.json(envelope(invalid));
    assert.equal((await solve()).status, 502);
  }
  const truncated = envelope(solved);
  truncated.choices[0].finish_reason = "length";
  for (const reply of [() => Response.json(truncated), () => new Response("invalid json", {
    headers: { "Content-Type": "application/json" },
  }), () => new Response(null, {status: 402}), () => { throw new Error("offline"); }]) {
    mock.reply = reply;
    assert.equal((await solve()).status, 502);
  }
});

test("aborted or timed-out model requests stay charged and are never retried", async t => {
  const { send, ticket, mock, calls, db } = harness(t);
  const controller = new AbortController();
  const started = Promise.withResolvers();
  mock.reply = ({ signal }) => new Promise((_, reject) => {
    started.resolve();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
  const result = send(await ticket(), undefined, {signal: controller.signal});
  await started.promise;
  controller.abort();
  assert.equal((await result).status, 499);
  const original = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", ms => original(ms === 20000 ? 10 : ms));
  const keepAlive = setTimeout(() => {}, 1000);
  t.after(() => clearTimeout(keepAlive));
  assert.equal((await send(await ticket())).status, 504);
  assert.equal(calls.length, 2);
  assert.equal(db.prepare("SELECT used_total FROM solve_budget").get().used_total, 2);
});


test("incomplete D1 migration or outage prevents spending even with an issued ticket", async t => {
  const { ticket, send, calls, db, issue } = harness(t);
  const credential = await ticket();
  db.exec("DROP TRIGGER solve_reserve");
  assert.equal((await send(credential)).status, 429);
  assert.equal((await issue()).status, 429);
  db.exec("DROP TABLE solve_budget");
  assert.equal((await send(credential)).status, 503);
  assert.equal(calls.length, 0);
});

test("failed challenges cannot spend another network's issuance allowance", async t => {
  const { issue, mock, env } = harness(t);
  let verified = 0;
  env.SOLVE_RATE_LIMIT.limit = async ({ key }) => ({
    success: key !== "issue:global" || ++verified <= 1,
  });
  mock.verify = () => Response.json({ success: false });
  assert.equal((await issue()).status, 403);
  assert.equal(verified, 0);
  mock.verify = () => Response.json(verification());
  assert.equal((await issue({ address: "192.0.2.234" })).status, 200);
  assert.equal((await issue()).status, 429);
});

test("an upgrade carries forward daily and cumulative reservations exactly once", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("../solver/budget.sql", import.meta.url), "utf8"));
  db.exec(`UPDATE solve_budget SET day=date('now'), used_today=1, used_total=3,
    daily_limit=10, total_limit=100, valid_until=unixepoch()+300`);
  const migration = readFileSync(new URL("../solver/public-budget.sql", import.meta.url), "utf8");
  db.exec(migration);
  const policy = db.prepare("SELECT * FROM solve_public_policy").get();
  assert.equal(policy.approved, 0);
  assert.equal(policy.tokens_today, 1049600);
  assert.equal(policy.tokens_total, 3148800);
  assert.equal(policy.microusd_today, 315802);
  assert.equal(policy.microusd_total, 947406);
  db.exec(`UPDATE solve_public_policy SET approved=1, visitor_daily=1, reserve_tokens=1049600,
    reserve_microusd=315802, daily_tokens=5000000, total_tokens=5000000,
    daily_microusd=315802, total_microusd=2000000`);
  const open = db.prepare("SELECT 1 FROM solve_admission");
  assert.equal(open.get(), undefined);
  db.exec("UPDATE solve_public_policy SET daily_microusd=631604, total_microusd=947406");
  assert.equal(open.get(), undefined);
  db.exec("UPDATE solve_public_policy SET total_microusd=2000000, tokens_total=3200000");
  db.exec(migration);
  assert.ok(open.get());
  assert.equal(db.prepare("SELECT tokens_total FROM solve_public_policy").get().tokens_total, 3200000);
});

test("Android requires Siteverify action and cdata, verifier and exact payload, shares web quota", async t => {
  const { env, issue, request, send, mock, calls, db, ticket } = harness(t);
  const Origin = "https://localhost";
  const android = { headers: { Origin } };
  const verifier = "bc".repeat(32);
  const question = { prompt: "合成题" };
  const { digest } = await import("../solver/admission.mjs");
  const binding = await digest(JSON.stringify([verifier, question.prompt, null]));
  const proof = { binding, challenge: "mobile-test" };
  assert.equal((await issue(android, proof)).status, 403);
  env.ANDROID_ENABLED = "true";
  const check = await request("/android-check");
  assert.match(await check.text(), /ticang_android/);
  assert.match(check.headers.get("Content-Security-Policy"), /frame-ancestors 'none'/);
  const preflight = await worker.fetch(new Request(origin + "/api/solve", { method: "OPTIONS", headers: { Origin } }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), Origin);
  assert.equal((await issue(android, proof)).status, 403);
  const webTicket = await ticket();
  const verified = { ...verification(), action: "ticang_android", cdata: binding };
  for (const override of [{ cdata: "0".repeat(64) }, { action: "ticang_solve" }, { success: false }]) {
    mock.verify = () => Response.json({ ...verified, ...override });
    assert.equal((await issue(android, proof)).status, 403);
  }
  mock.verify = () => Response.json(verified);
  assert.equal((await issue({ headers: { ...android.headers, "CF-Worker": "test" } }, proof)).status, 403);
  assert.equal((await issue({ ...android, edge: false }, proof)).status, 403);
  const mobile = (await (await issue(android, proof)).json()).ticket;
  assert.match(mobile, /^[a-f0-9]{64}$/);
  assert.equal((await issue(android, proof)).status, 429);
  const headers = { Origin, "X-Ticang-Verifier": verifier };
  assert.equal((await send(mobile, question, android)).status, 403);
  assert.equal((await send(mobile, question)).status, 429);
  assert.equal((await send(webTicket, question, { headers })).status, 429);
  assert.equal((await send(mobile, question, { headers, address: "192.0.2.9" })).status, 429);
  assert.equal((await send(mobile, question, { headers: { Origin, "X-Ticang-Verifier": "aa".repeat(32) } })).status, 429);
  assert.equal((await send(mobile, { prompt: "替换题" }, { headers })).status, 429);
  assert.equal(calls.length, 0);
  db.exec("UPDATE solve_public_policy SET visitor_daily=1");
  const replies = await Promise.all(Array.from({length: 8}, () => send(mobile, question, { headers })));
  assert.equal(replies.filter(r => r.status === 200).length, 1);
  assert.equal((await send(webTicket, question)).status, 429);
  assert.equal(calls.length, 1);
  assert.equal(db.prepare("SELECT used_total FROM solve_budget").get().used_total, 1);
  env.WEB_ENABLED = "false";
  assert.equal((await issue()).status, 503);
  env.SOLVE_ENABLED = "false";
  assert.equal((await request("/android-check")).status, 503);
});
