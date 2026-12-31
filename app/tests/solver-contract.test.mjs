import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../solver/worker.mjs";
import { digest } from "../solver/admission.mjs";

const origin = "https://ticang.example";
const ip = "192.0.2.123";
const solved = { status: "solved", answer: " 示例 ", points: " 契约占位 " };
const envelope = content => ({ choices: [{
  finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(content) },
}] });
const verification = () => ({
  success: true, hostname: "ticang.example", action: "ticang_solve", challenge_ts: new Date().toISOString(),
});

function harness(t, ctx) {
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
    const req = new Request((env.SOLVE_ORIGIN || origin) + "/api/solve" + path, body === undefined ? { headers } : {
      method: "POST", body: JSON.stringify(body), signal,
      headers: {
        Origin: origin, "Content-Type": "application/json", "CF-Connecting-IP": address,
        "X-Forwarded-For": "198.51.100.42", ...(ticket && { Authorization: "Bearer " + ticket }), ...headers,
      },
    });
    if (edge) Object.defineProperty(req, "cf", { value: { colo: "SJC", asn: 1234 } });
    return worker.fetch(req, env, ctx);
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
  const { send, ticket, mock, calls, db, env } = harness(t);
  enableReview(db, env);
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
  assert.deepEqual(totals(db), [2099200,2099200,631604,631604]);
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

function trialHarness(t) {
  const h = harness(t);
  h.db.exec(readFileSync(new URL("../solver/trial.sql", import.meta.url), "utf8"));
  Object.assign(h.env, {
    SOLVE_MODE: "trial",
    SOLVE_ORIGIN: "https://ticang-api.fixture.workers.dev",
    WEB_ENABLED: "false",
    ANDROID_ENABLED: "true",
  });
  delete h.env.SOLVE_EDGE_SECRET;
  const native = (client, headers = {}) => ({
    edge: false,
    headers: { Origin: "https://localhost", ...(client && { "X-Ticang-Trial": client }), ...headers },
  });
  async function invite(code, daily = 1, total = 2) {
    h.db.prepare(`INSERT INTO solve_trials (code_digest, expires, daily_limit, total_limit)
      VALUES (?,unixepoch()+900,?,?)`).run(await digest(code), daily, total);
  }
  const activate = (code, client) => h.request("/activate", { code, client }, native());
  return { ...h, native, invite, activate };
}

test("workers.dev refuses public mode, and trial activation needs an invitation, approval, and both migrations", async t => {
  const { env, db, request, issue, native, invite, activate, calls, checks } = trialHarness(t);
  const code = "ab".repeat(32), client = "de".repeat(32);
  await invite(code);
  env.SOLVE_MODE = "public";
  env.SOLVE_EDGE_SECRET = "10".repeat(32);
  env.WEB_ENABLED = "true";
  assert.equal((await request("/status")).status, 503);
  assert.equal((await issue(native(client))).status, 503);
  env.SOLVE_MODE = "trial";
  assert.equal((await request("/status", undefined, native())).status, 503);
  env.WEB_ENABLED = "false";
  assert.equal((await request("/status")).status, 503);
  assert.deepEqual(await (await request("/status", undefined, native())).json(),
    { enabled: true, siteKey: "public-test-key", mode: "trial", activated: false });
  assert.match(await (await request("/android-check")).text(), /ticang_trial/);
  const preflight = await worker.fetch(new Request(env.SOLVE_ORIGIN + "/api/solve/activate", {
    method: "OPTIONS", headers: { Origin: "https://localhost" },
  }), env);
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get("Access-Control-Allow-Headers"), /X-Ticang-Trial/);
  assert.equal((await issue(native(client, {
    "CF-Connecting-IP": "192.0.2.15", "x-real-ip": "192.0.2.16", Cookie: "auth=forged",
  }), { binding: "ab".repeat(32), challenge: "synthetic" })).status, 403);
  assert.equal((await activate("0".repeat(64), client)).status, 403);
  assert.equal((await request("/activate", { code, client })).status, 503);
  assert.equal((await activate(code, code)).status, 403);
  db.exec("UPDATE solve_public_policy SET approved=0");
  assert.equal((await activate(code, client)).status, 503);
  db.exec("UPDATE solve_public_policy SET approved=1");
  const clients = Array.from({length: 8}, (_, index) => String(index + 1).repeat(64));
  const attempts = await Promise.all(clients.map(proof => activate(code, proof)));
  assert.equal(attempts.filter(r => r.status === 200).length, 1);
  const winner = clients[attempts.findIndex(r => r.status === 200)];
  assert.equal((await activate(code, winner)).status, 200);
  assert.equal((await (await request("/status", undefined, native(winner))).json()).activated, true);
  assert.equal((await (await request("/status", undefined, native(client))).json()).activated, false);
  db.exec("UPDATE solve_trials SET expires=unixepoch()");
  assert.equal((await activate(code, winner)).status, 403);
  db.exec("DROP TRIGGER solve_trial_reserve");
  assert.deepEqual(await (await request("/status", undefined, native())).json(), { enabled: false });
  assert.equal((await activate(code, winner)).status, 503);
  assert.deepEqual([calls.length, checks.length], [0, 0]);
});

test("trial credentials, approved payload and live grants gate one-use tickets and atomic UTC-day quotas", async t => {
  const { db, env, request, issue, send, mock, calls, checks, native, invite, activate } = trialHarness(t);
  const client = "aa".repeat(32), other = "bb".repeat(32), verifier = "cc".repeat(32);
  const prompt = "合成题";
  const binding = await digest(JSON.stringify([verifier, prompt, null]));
  const firstCode = "11".repeat(32), otherCode = "22".repeat(32);
  await invite(firstCode);
  await invite(otherCode);
  assert.equal((await activate(firstCode, client)).status, 200);
  assert.equal((await activate(otherCode, other)).status, 200);
  const verified = { ...verification(), hostname: new URL(env.SOLVE_ORIGIN).hostname, action: "ticang_trial", cdata: binding };
  const check = (client, challenge) => issue(native(client), { binding, challenge });
  mock.verify = () => Response.json({ ...verified, action: "ticang_android" });
  assert.equal((await check(client, "wrong-action")).status, 403);
  mock.verify = () => Response.json({ ...verified, cdata: "0".repeat(64) });
  assert.equal((await check(client, "wrong-payload")).status, 403);
  mock.verify = () => Response.json(verified);
  const proofs = await Promise.all(Array.from({length: 6}, async (_, index) => {
    const reply = await check(client, "trial-unique-" + index);
    assert.equal(reply.status, 200);
    return (await reply.json()).ticket;
  }));
  assert.equal((await check(client, "trial-unique-0")).status, 429);
  const headers = { "X-Ticang-Verifier": verifier };
  const solve = (credential, client, text = prompt) => send(credential, { prompt: text }, native(client, headers));
  assert.equal((await solve(proofs[0], other)).status, 429);
  assert.equal((await solve(proofs[0], client, "替换题")).status, 429);
  assert.equal((await send(proofs[0], { prompt }, native(client, { ...headers, "CF-Worker": "synthetic" }))).status, 403);
  assert.equal((await send(proofs[0], { prompt }, native(client, {
    ...headers, "CF-Connecting-IP": "2a06:98c0:3600:0:0:0:0:103",
  }))).status, 403);
  assert.equal(calls.length, 0);
  // Force a failure in the shared AFTER trigger, after the trial BEFORE
  // trigger has charged this grant. All writes must roll back together.
  db.exec(`CREATE TRIGGER fail_ledger BEFORE UPDATE OF tokens_total ON solve_public_policy
    BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END`);
  assert.equal((await solve(proofs[0], client)).status, 503);
  assert.equal(db.prepare("SELECT sum(used) AS n FROM solve_tickets").get().n, 0);
  assert.equal(db.prepare("SELECT sum(used_total) AS n FROM solve_trials").get().n, 0);
  assert.equal(db.prepare("SELECT used_total FROM solve_budget").get().used_total, 0);
  assert.equal(db.prepare("SELECT microusd_total FROM solve_public_policy").get().microusd_total, 0);
  assert.equal(calls.length, 0);
  db.exec("DROP TRIGGER fail_ledger");
  const replies = await Promise.all([...proofs, proofs[0]].map(ticket => solve(ticket, client)));
  assert.equal(replies.filter(r => r.status === 200).length, 1);
  assert.equal((await check(client, "over-daily")).status, 429);
  assert.equal((await (await request("/status", undefined, native(client))).json()).activated, true);
  db.exec("UPDATE solve_trials SET day=date('now','-1 day')");
  const reply = await check(client, "day-two");
  assert.equal(reply.status, 200);
  assert.equal((await solve((await reply.json()).ticket, client)).status, 200);
  const exhausted = await check(client, "over-total");
  assert.equal(exhausted.status, 403);
  assert.deepEqual(await exhausted.json(), { error: "trial" });
  assert.equal((await (await request("/status", undefined, native(client))).json()).activated, false);
  assert.equal((await activate(firstCode, client)).status, 403);
  const replacementCode = "33".repeat(32);
  await invite(replacementCode);
  assert.equal((await activate(replacementCode, "dd".repeat(32))).status, 200);
  const revoked = (await (await check(other, "before-revoke")).json()).ticket;
  const checkCount = checks.length;
  db.prepare("UPDATE solve_trials SET revoked=1 WHERE code_digest=?").run(await digest(otherCode));
  assert.equal((await solve(revoked, other)).status, 403);
  assert.equal((await check(other, "after-revoke")).status, 403);
  assert.equal(checks.length, checkCount);
  assert.equal(calls.length, 2);
  assert.equal(db.prepare("SELECT used_total FROM solve_budget").get().used_total, 2);
  assert.equal(db.prepare("SELECT microusd_total FROM solve_public_policy").get().microusd_total, 2 * 315802);
  assert.equal(db.prepare("SELECT used_total FROM solve_trials WHERE code_digest=?").get(await digest(firstCode)).used_total, 2);
});

const migration = readFileSync(new URL("../solver/settlement.sql", import.meta.url), "utf8");
const openWindow = `INSERT INTO solve_price_windows(tariff,currency,valid_until)
  VALUES ('flash-1214-3-12-v1','USD',unixepoch()+300)`;
const confirm = `INSERT INTO solve_confirmations
  (provider_digest,revision,input_tokens,output_tokens,currency,charged_microunits) VALUES (?,1,101,20,'USD',?)`;
const totals = db => Object.values(db.prepare(`SELECT tokens_today,tokens_total,microusd_today,microusd_total
  FROM solve_public_policy`).get());

function metered(overrides = {}) {
  const { choices } = envelope(solved);
  choices[0].index = 0;
  return {
    choices, id: crypto.randomUUID(), model: "deepseek-flash", object: "chat.completion",
    created: Math.floor(Date.now()/1000),
    usage: { prompt_tokens: 101, completion_tokens: 20, total_tokens: 121,
      prompt_cache_hit_tokens: 10, prompt_cache_miss_tokens: 91, prompt_tokens_details: { cached_tokens: 10 } },
    ...overrides,
  };
}

function enableReview(db, env) {
  db.exec(migration);
  db.exec(openWindow);
  env.SOLVE_USAGE_REVIEW = "true";
}

test("only new matched bills release unused peak headroom, never request counts", async t => {
  const { db, env, solve, mock, issue } = harness(t);
  mock.reply = () => Response.json(metered());
  assert.equal((await solve()).status, 200);
  enableReview(db, env);
  db.exec(migration);
  db.exec(`UPDATE solve_budget SET total_limit=6;
    UPDATE solve_public_policy SET total_microusd=632000,total_tokens=2100000`);
  assert.equal(db.prepare("SELECT count(*) FROM solve_receipts").get()["count(*)"], 0);
  for (let i = 1; i <= 5; i++) {
    const data = metered();
    mock.reply = () => Response.json(data);
    assert.equal((await solve()).status, 200);
    const held = 631604 + (i-1)*55;
    assert.equal(totals(db)[3], held);
    assert.equal((await issue()).status, 429);
    const id = await digest(data.id);
    assert.throws(() => db.prepare(confirm).run(id, 56));
    assert.equal(totals(db)[3], held);
    db.prepare(confirm).run(id, 50);
    assert.throws(() => db.prepare(confirm).run(id, 50), /duplicate/);
    const tokens = 1049600 + i*121, cost = 315802 + i*55;
    assert.deepEqual(totals(db), [tokens,tokens,cost,cost]);
  }
  assert.equal((await issue()).status, 429);
  assert.equal(db.prepare("SELECT used_total FROM solve_budget").get().used_total, 6);
  assert.equal(db.prepare("SELECT used FROM solve_visitors").get().used, 6);
});

test("incomplete, inconsistent, extra, stale, uncertain or replayed usage cannot release funds", async t => {
  const { db, env, solve, mock } = harness(t);
  enableReview(db, env);
  const { usage } = metered();
  const valid = metered();
  const samples = [metered({ usage: undefined }), metered({ model: "other" }), metered({ created: 0 }),
    metered(envelope({status:"uncertain"})), ...[
      {total_tokens: 0}, {prompt_tokens: -1}, {completion_tokens: 1.5}, {prompt_cache_hit_tokens: 9},
      {prompt_tokens_details: undefined}, {completion_tokens: 1025, total_tokens: 1126},
      {server_tool_use: {}}, {completion_tokens_details:{reasoning_tokens:21}},
    ].map(fields => metered({usage: {...usage,...fields}})), valid, valid];
  for (const sample of samples) {
    mock.reply = () => Response.json(sample);
    assert.equal((await solve()).status, 200);
  }
  assert.equal(db.prepare("SELECT count(provider_digest) AS n FROM solve_receipts").get().n, 1);
  assert.equal(totals(db)[3], samples.length * 315802);
});

test("UTC rollover, reapproval, repricing and D1 failures retain full debits", async t => {
  for (const change of [
    "UPDATE solve_receipts SET reserved_at=reserved_at-86400",
    "UPDATE solve_public_policy SET approved=0; UPDATE solve_public_policy SET approved=1",
    openWindow, "UPDATE solve_price_windows SET valid_until=0",
    "CREATE TRIGGER fail AFTER UPDATE ON solve_public_policy BEGIN SELECT RAISE(ABORT,'DB error'); END",
    "CREATE TRIGGER fail BEFORE UPDATE ON solve_receipts BEGIN SELECT RAISE(ABORT,'DB error'); END",
  ]) {
    const { db, env, solve, mock } = harness(t);
    enableReview(db, env);
    const data = metered();
    mock.reply = () => Response.json(data);
    if (change.includes("ON solve_receipts")) db.exec(change);
    assert.equal((await solve()).status, 200);
    if (!change.includes("ON solve_receipts")) db.exec(change);
    const id = await digest(data.id);
    assert.throws(() => db.prepare(confirm).run(id, 50));
    assert.deepEqual(totals(db), [1049600,1049600,315802,315802]);
    assert.equal(db.prepare("SELECT count(*) AS n FROM solve_confirmations").get().n, 0);
  }
});

test("CNY invoices use the published CNY ceiling and keep USD peak headroom", async t => {
  const { db, env, solve, mock } = harness(t);
  db.exec(migration);
  db.exec(openWindow.replace("'USD'", "'CNY'"));
  env.SOLVE_USAGE_REVIEW = "true";
  const data = metered();
  mock.reply = () => Response.json(data);
  assert.equal((await solve()).status, 200);
  const id = await digest(data.id);
  assert.throws(() => db.prepare(confirm).run(id, 55));
  const cny = db.prepare(confirm.replace("'USD'", "'CNY'"));
  assert.throws(() => cny.run(id, 363));
  cny.run(id, 362);
  assert.deepEqual(totals(db), [121,121,55,55]);
});

test("unconfirmed, failed and previous UTC day reservations cannot fund new calls", async t => {
  const { db, env, solve, mock, issue, calls } = harness(t);
  enableReview(db, env);
  db.exec("UPDATE solve_public_policy SET daily_microusd=315802,total_microusd=631604");
  const data = metered();
  mock.reply = () => Response.json(data);
  assert.equal((await solve()).status, 200);
  assert.equal((await issue()).status, 429);
  db.exec(`UPDATE solve_receipts SET reserved_at=reserved_at-86400;
    UPDATE solve_budget SET day=date('now','-1 day');
    UPDATE solve_public_policy SET day=date('now','-1 day')`);
  mock.reply = () => Response.json(metered(), {status: 502});
  assert.equal((await solve()).status, 502);
  const id = await digest(data.id);
  assert.throws(() => db.prepare(confirm).run(id, 50));
  assert.deepEqual(totals(db), [1049600,2099200,315802,631604]);
  assert.equal((await issue()).status, 429);
  assert.equal(calls.length, 2);
});

test("slow receipt storage cannot turn an on-time answer into a timeout", async t => {
  const pending = [];
  const { db, env, solve, mock } = harness(t, { waitUntil: task => pending.push(task) });
  enableReview(db, env);
  mock.reply = () => Response.json(metered());
  const deadline = new AbortController();
  const originalTimeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, "timeout", ms => ms === 20000 ? deadline.signal : originalTimeout(ms));
  const prepare = env.BUDGET.prepare;
  const write = Promise.withResolvers();
  const started = Promise.withResolvers();
  env.BUDGET.prepare = sql => {
    if (!sql.startsWith("UPDATE solve_receipts")) return prepare(sql);
    return { bind: () => ({ run: () => {
      started.resolve();
      return write.promise;
    } }) };
  };
  const response = solve();
  await started.promise;
  deadline.abort();
  assert.equal(pending.length, 1);
  assert.equal((await response).status, 200);
  write.reject(new Error("unavailable"));
  await Promise.all(pending);
  assert.deepEqual(totals(db), [1049600,1049600,315802,315802]);
});
