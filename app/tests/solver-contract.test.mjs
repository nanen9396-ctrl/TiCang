import test from "node:test";
import assert from "node:assert/strict";
import worker from "../solver/worker.mjs";

const origin = "https://ticang.example";
const env = {
  SOLVE_ENABLED: "true",
  SOLVE_ORIGIN: origin,
  SOLVE_UPSTREAM: "https://adapter.example/solve",
  SOLVE_TOKEN: "test-only-placeholder",
  SOLVE_RATE_LIMIT: { limit: async () => ({ success: true }) },
};
const request = (body, headers) => new Request(origin + "/api/solve", {
  method: "POST", body: JSON.stringify(body),
  headers: { Origin: origin, "Content-Type": "application/json", ...headers },
});

test("disabled, missing rate limiter, wrong origin, images, and excessive payloads fail closed", async t => {
  const network = t.mock.method(globalThis, "fetch", async () => assert.fail("Unexpected upstream request"));
  assert.equal((await worker.fetch(request({ prompt: "题目" }), {})).status, 503);
  assert.equal((await worker.fetch(request({ prompt: "题目" }), { ...env, SOLVE_RATE_LIMIT: undefined })).status, 503);
  assert.equal((await worker.fetch(request({ prompt: "题目" }, { Origin: "https://other.example" }), env)).status, 403);
  assert.equal((await worker.fetch(request({ prompt: "题目", image: "base64" }), env)).status, 400);
  assert.equal((await worker.fetch(request({ prompt: "题".repeat(6000) }), env)).status, 413);
  assert.equal((await worker.fetch(request({ prompt: "题目" }), { ...env, SOLVE_RATE_LIMIT: { limit: async () => ({ success: false }) } })).status, 429);
  assert.equal(network.mock.callCount(), 0);
});

test("stubbed adapter contract redacts token and response extras and normalizes refused or invalid output", async t => {
  let upstream = { status: "solved", answer: " 示例 ", points: " 内部契约测试 ", extra: "ignored" };
  const network = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(url.href, env.SOLVE_UPSTREAM);
    assert.equal(init.headers.Authorization, "Bearer " + env.SOLVE_TOKEN);
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(init.body), { prompt: "题目" });
    return Response.json(upstream);
  });
  const send = () => worker.fetch(request({ prompt: " 题目 " }), env);
  const response = await send();
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await response.json(), { status: "solved", answer: "示例", points: "内部契约测试" });
  upstream = { status: "uncertain", answer: "ignored" };
  assert.deepEqual(await (await send()).json(), { status: "uncertain" });
  upstream = { status: "solved", answer: "" };
  assert.equal((await send()).status, 502);
  network.mock.mockImplementation(async () => { throw new Error("test-only"); });
  assert.equal((await send()).status, 502);
});

test("forwards abort signals to the optional adapter without sending additional question data", async t => {
  const controller = new AbortController();
  let started;
  const inFlight = new Promise(resolve => { started = resolve; });
  t.mock.method(globalThis, "fetch", async (_url, { signal }) => {
    started();
    return new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const result = worker.fetch(new Request(request({ prompt: "题目" }), { signal: controller.signal }), env);
  await inFlight;
  controller.abort();
  assert.equal((await result).status, 502);
});
