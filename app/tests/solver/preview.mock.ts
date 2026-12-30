import { expect, test, type Page } from "@playwright/test";
import { cleanJpeg, jpegPrefix } from "../../src/solve-image";
import { completion } from "../../solver/deepseek.mjs";

const prompt = "合成题 ABC 直角三角形，求斜边 c，a²+b²=c²";
const solved = { status: "solved", answer: "模拟结果", points: "仅测试契约" };

async function open(page: Page, ocr = "本机 OCR") {
  await page.goto("/");
  await page.evaluate(async ({ prompt, ocr }) => {
    const store = await import("/src/wrongbook-store.ts");
    const canvas = document.createElement("canvas");
    canvas.width = 2400;
    canvas.height = 1200;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 2400, 1200);
    ctx.fillStyle = "black";
    ctx.font = "76px sans-serif";
    ctx.fillText("outside-selection", 5, 100);
    ctx.fillText("a² + b² = c²", 550, 420);
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(1300, 320);
    ctx.lineTo(1300, 850);
    ctx.lineTo(1830, 850);
    ctx.closePath();
    ctx.stroke();
    const image = await new Promise<Blob>(resolve => canvas.toBlob(blob => resolve(blob!)));
    await store.addQuestion({
      id: "test", prompt, answer: "", ocr, target: "高中课程", subject: "数学", questionType: "解答题",
      note: "private-note", latexNote: "private-formula", workingAnswer: "private-answer",
      crop: { left: .2, top: .2, right: .8, bottom: .8 }, createdAt: new Date().toISOString(), image,
    });
    localStorage.setItem("ticang.recent", "open");
  }, { prompt, ocr });
  await page.reload();
  await page.locator(".recent-list .q-card").tap();
  await page.getByTestId("flow-current").locator(".q-card").tap();
  await expect(page.getByLabel("题目文字")).toHaveValue(prompt);
}

async function saved(page: Page) {
  return page.evaluate(async () => {
    const store = await import("/src/wrongbook-store.ts");
    const [question] = await store.listQuestions();
    return { answer: question.answer, source: question.source, verification: question.verification,
      bytes: question.image.size, note: question.note, points: question.points };
  });
}

const ticket = "a".repeat(64);

test.beforeEach(async ({ page }) => {
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    return url.origin === "http://127.0.0.1:4189" && url.pathname !== "/api/solve"
      ? route.continue() : route.abort();
  });
  await page.route("**/api/solve/status", route => route.fulfill({ json: { enabled: true, siteKey: "test-site" } }));
  await page.route("**/api/solve/ticket", route => {
    expect(route.request().postDataJSON()).toEqual({ challenge: "mock-challenge" });
    return route.fulfill({ json: { ticket } });
  });
  await page.route("https://challenges.cloudflare.com/**", route => route.fulfill({
    contentType: "application/javascript",
    body: `window.turnstile = {
      render: (_host, options) => {
        if (options.sitekey !== "test-site" || options.action !== "ticang_solve") throw Error("invalid widget");
        queueMicrotask(() => options.callback("mock-challenge"));
        return "test-widget";
      },
      remove: () => {},
    };`,
  }));
});

test("no consent, offline and text-only uncertainty preserve local image and notes", async ({page, context}) => {
  const calls = [];
  await page.route("**/api/solve", route => {
    expect(route.request().headers().authorization).toBe("Bearer " + ticket);
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { status: "uncertain" } });
  });
  await open(page);
  const initial = await saved(page);
  const send = page.getByText("同意仅发送题干");
  page.once("dialog", d => d.dismiss());
  await send.tap();
  expect(calls).toEqual([]);
  page.on("dialog", d => d.accept());
  await context.setOffline(true);
  await send.tap();
  await expect(page.getByText(/当前离线/)).toBeVisible();
  expect(calls).toEqual([]);
  await context.setOffline(false);
  await send.tap();
  await expect(page.getByText(/无法确定/)).toBeVisible();
  expect(calls).toEqual([{ prompt }]);
  expect(await saved(page)).toEqual(initial);
});

test("formula and geometry selection is exactly the approved sanitized JPEG", async ({page}, info) => {
  let body;
  await page.route("**/api/solve", route => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: solved });
  });
  await open(page);
  const initial = await saved(page);
  await page.getByLabel("附上本题裁剪选区").check();
  const preview = page.getByAltText("本次发送的选区");
  await expect(preview).toHaveJSProperty("naturalWidth", 1280);
  await expect(preview).toHaveJSProperty("naturalHeight", 640);
  await expect(page.getByRole("button", { name: "刷新连接状态" })).toHaveCount(0);
  const image = await preview.getAttribute("src");
  expect(cleanJpeg(image!)).toBe(image);
  const exif = btoa(atob(image!.slice(jpegPrefix.length)).replace(/^../s, prefix =>
    prefix + "\xff\xe1\x00\x08Exif\x00\x00"));
  expect(cleanJpeg(jpegPrefix + exif)).toBe(image);
  await preview.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("selection.png") });
  expect(body).toBeUndefined();
  page.once("dialog", d => d.accept());
  await page.getByText("同意发送题干和预览选区").tap();
  await expect(page.getByLabel("正确答案")).toHaveValue(solved.answer);
  expect(body).toEqual({ prompt, image });
  expect(completion(prompt, image).messages[1].content[1]).toEqual({ type: "image_url", image_url: { url: image } });
  expect(await saved(page)).toMatchObject({ bytes: initial.bytes, verification: "待核对", source: "AI 生成答案" });
  await page.getByLabel("正确答案").fill("用户改错");
  await page.getByRole("button", { name: "保存修改" }).tap();
  await expect.poll(() => saved(page)).toMatchObject({ source: "用户修改", answer: "用户改错" });
});

test("a correction or later user answer wins at the IndexedDB write boundary", async ({page}) => {
  await open(page, "订正答案：5");
  await expect(page.getByText("同意仅发送题干")).toHaveCount(0);
  const results = await page.evaluate(async generated => {
    const store = await import("/src/wrongbook-store.ts");
    const [q] = await store.listQuestions();
    const write = () => store.writeGeneratedAnswer(q, generated, new AbortController().signal);
    const correction = await write();
    await store.updateQuestion({ ...q, answer: "用户改错", source: "用户修改" });
    const edit = await write();
    return [!!correction, !!edit];
  }, solved);
  expect(results).toEqual([false, false]);
  expect((await saved(page)).answer).toBe("用户改错");
});

test("cancel pending text request and retry after denied anonymous credential", async ({page}) => {
  await open(page);
  const initial = await saved(page);
  page.on("dialog", d => d.accept());
  const gate = Promise.withResolvers<void>();
  let count = 0;
  await page.route("**/api/solve", async route => {
    count++;
    if (count === 1) {
      await gate.promise;
      await route.fulfill({ json: solved });
    } else await route.fulfill({ status: 403 });
  });
  const send = page.getByText("同意仅发送题干");
  await send.tap();
  await expect.poll(() => count).toBe(1);
  await page.getByText("取消解题").tap();
  await expect(page.getByText(/已取消/)).toBeVisible();
  gate.resolve();
  await send.tap();
  await expect(page.getByText(/人机校验或匿名凭证未通过/)).toBeVisible();
  expect(await saved(page)).toEqual(initial);
});


test("disabled status leaves details usable without requesting a challenge", async ({ page }) => {
  let external = 0;
  page.on("request", request => {
    if (request.url().startsWith("https://challenges.cloudflare.com")) external++;
  });
  await page.route("**/api/solve/status", route => route.fulfill({ json: { enabled: false } }));
  await open(page);
  await expect(page.getByText(/云解题服务已关闭/)).toBeVisible();
  await expect(page.getByText("同意仅发送题干")).toHaveCount(0);
  await expect(page.getByLabel("正确答案")).toBeEditable();
  expect(external).toBe(0);
});

// Only the mock bridge uses browser routing to exercise the existing Worker fixtures.
async function installTransport(page: Page, origin: string) {
  await page.addInitScript(api => {
    const routed = window.fetch.bind(window);
    const pending = new Map<string, AbortController>();
    Object.assign(window, {
      mockTransport: async (method: string, input: {
        id: string; op: string; payload?: object; ticket?: string; trial?: string; verifier?: string;
      }) => {
        const { id, op, payload, ticket, trial, verifier } = input;
        if (method === "abortExchange") return pending.get(id)?.abort();
        if (!/^[a-f0-9]{64}$/.test(id) || !["status", "activate", "ticket", "solve"].includes(op)) throw Error("INVALID");
        const controller = new AbortController();
        pending.set(id, controller);
        try {
          const response = await routed(api + "/api/solve" + (op === "solve" ? "" : "/" + op), {
            signal: controller.signal, method: payload ? "POST" : "GET", body: JSON.stringify(payload),
            headers: {
              ...(trial && { "X-Ticang-Trial": trial }),
              ...(ticket && { Authorization: "Bearer " + ticket }),
              ...(verifier && { "X-Ticang-Verifier": verifier }),
            },
          });
          return { status: response.status, type: response.headers.get("Content-Type"), body: await response.text() };
        } catch {
          throw Error("CONNECT");
        } finally {
          pending.delete(id);
        }
      },
    });
    window.fetch = (url, options) => {
      if (String(url).startsWith(api + "/api/solve")) throw Error("WebView transport blocked");
      return routed(url, options);
    };
  }, origin);
}

test("Android bridge sends a fresh commitment only after consent, then redeems it for the approved crop", async ({page}) => {
  const origin = "https://ticang.example";
  const bindings: string[] = [];
  await page.exposeFunction("recordBinding", (binding: string) => bindings.push(binding));
  await installTransport(page, origin);
  await page.addInitScript(api => {
    Object.defineProperty(window, "androidBridge", { value: {} });
    Object.defineProperty(window, "Capacitor", { writable: true, value: {
      PluginHeaders: [{ name: "SolveCheck", methods: ["configuration", "verify", "cancel", "exchange", "abortExchange"].map(name => ({ name, rtype: "promise" })) }],
      nativePromise: async (plugin: string, method: string, data: { binding: string }) => {
        if (plugin !== "SolveCheck") return {};
        if (method === "exchange" || method === "abortExchange") {
          return (window as Window & { mockTransport(method: string, input: unknown): Promise<unknown> }).mockTransport(method, data);
        }
        if (method === "configuration") return { origin: api };
        if (method !== "verify" || Object.keys(data).join() !== "binding") throw Error("unexpected bridge data");
        const record = (window as Window & { recordBinding?: (value: string) => Promise<number> }).recordBinding!;
        const attempt = await record(data.binding);
        if (attempt === 1) throw new Error("校验取消，请重试");
        return { challenge: "synthetic-android" };
      },
    } });
  }, origin);
  const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:4189" };
  await page.route(origin + "/api/solve/status", route => route.fulfill({ headers, json: { enabled: true, siteKey: "test" } }));
  let issued = 0;
  await page.route(origin + "/api/solve/ticket", route => {
    expect(route.request().postDataJSON()).toEqual({ binding: bindings[1], challenge: "synthetic-android" });
    issued++;
    return route.fulfill({ headers, json: { ticket } });
  });
  await open(page);
  const before = await saved(page);
  await page.getByLabel("附上本题裁剪选区").check();
  const preview = page.getByAltText("本次发送的选区");
  await expect(preview).toHaveJSProperty("naturalWidth", 1280);
  const image = await preview.getAttribute("src");
  await page.route(origin + "/api/solve", async route => {
    const request = route.request();
    expect(request.postDataJSON()).toEqual({ prompt, image });
    expect(request.headers().authorization).toBe("Bearer " + ticket);
    const verifier = request.headers()["x-ticang-verifier"];
    expect(verifier).toMatch(/^[0-9a-f]{64}$/);
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(JSON.stringify([verifier, prompt, image])).digest("hex")).toBe(bindings[1]);
    return route.fulfill({ headers, json: solved });
  });
  const send = page.getByText("同意发送题干和预览选区");
  page.once("dialog", d => d.dismiss());
  await send.tap();
  expect(bindings).toHaveLength(0);
  page.on("dialog", d => d.accept());
  await send.tap();
  await expect(page.getByText(/校验取消/)).toBeVisible();
  expect(issued).toBe(0);
  expect(await saved(page)).toEqual(before);
  // Cancelling discards crop consent, so the retry must explicitly opt in again.
  await page.getByLabel("附上本题裁剪选区").check();
  await expect(preview).toHaveAttribute("src", image!);
  await send.tap();
  await expect(page.getByLabel("正确答案")).toHaveValue(solved.answer);
  expect(issued).toBe(1);
  expect(new Set(bindings).size).toBe(2);
  expect(await saved(page)).toMatchObject({ bytes: before.bytes, note: before.note, verification: "待核对" });
});

async function olderAndroid(page: Page, origin: string) {
  await installTransport(page, origin);
  await page.addInitScript(api => {
    Object.defineProperty(AbortSignal, "any", { value: undefined });
    Object.defineProperty(AbortSignal, "timeout", { value: undefined });
    Object.defineProperty(AbortSignal.prototype, "throwIfAborted", { value: undefined });
    Object.defineProperty(window, "androidBridge", { value: {} });
    Object.defineProperty(window, "Capacitor", { writable: true, value: {
      PluginHeaders: [{ name: "SolveCheck", methods: ["configuration", "verify", "cancel", "exchange", "abortExchange"].map(name => ({name, rtype: "promise"})) }],
      nativePromise: async (plugin: string, method: string, data: { binding?: string }) => {
        if (plugin !== "SolveCheck") return {};
        if (method === "exchange" || method === "abortExchange") {
          return (window as Window & { mockTransport(method: string, input: unknown): Promise<unknown> }).mockTransport(method, data);
        }
        if (method === "configuration") return { origin: api };
        if (method === "verify" && data.binding?.length === 64) return { challenge: "synthetic-trial" };
        return {};
      },
    } });
  }, origin);
}

test("APK trial activation binds an invitation to this client before any question leaves the device", async ({page}) => {
  const origin = "https://ticang-api.fixture.workers.dev";
  const invitation = "ab".repeat(32);
  await olderAndroid(page, origin);
  const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:4189" };
  let activated = false;
  let client = "";
  let downstream = 0;
  await page.route(origin + "/api/solve/status", route => route.fulfill({
    headers, json: { enabled: true, mode: "trial", activated, siteKey: "test" },
  }));
  await page.route(origin + "/api/solve/activate", route => {
    const data = route.request().postDataJSON();
    expect(Object.keys(data).sort()).toEqual(["client", "code"]);
    expect(data.code).toBe(invitation);
    expect(data.client).toMatch(/^[0-9a-f]{64}$/);
    expect(data.client).not.toBe(invitation);
    client = data.client;
    activated = true;
    return route.fulfill({ headers, json: { activated: true } });
  });
  await page.route(origin + "/api/solve/ticket", route => {
    expect(route.request().headers()["x-ticang-trial"]).toBe(client);
    expect(route.request().postDataJSON().challenge).toBe("synthetic-trial");
    downstream++;
    return route.fulfill({ headers, json: { ticket } });
  });
  await page.route(origin + "/api/solve", route => {
    expect(route.request().headers()["x-ticang-trial"]).toBe(client);
    expect(route.request().postDataJSON()).toEqual({ prompt });
    downstream++;
    return route.fulfill({ headers, json: { status: "uncertain" } });
  });
  await open(page);
  const before = await saved(page);
  await expect(page.getByText("同意仅发送题干")).toHaveCount(0);
  const entry = page.getByLabel("云解题试用激活码");
  await entry.fill("invalid");
  await page.getByText("激活云解题试用").tap();
  await expect(page.getByText(/完整的 64 位试用激活码/)).toBeVisible();
  expect(downstream).toBe(0);
  await entry.fill(invitation);
  await page.getByText("激活云解题试用").tap();
  await expect(page.getByText("同意仅发送题干")).toBeVisible();
  await expect(entry).toHaveCount(0);
  expect(downstream).toBe(0);
  await page.reload();
  await page.locator(".recent-list .q-card").tap();
  await page.getByTestId("flow-current").locator(".q-card").tap();
  await expect(page.getByText("同意仅发送题干")).toBeVisible();
  page.once("dialog", d => d.accept());
  await page.getByText("同意仅发送题干").tap();
  await expect(page.getByText(/无法确定/)).toBeVisible();
  expect(downstream).toBe(2);
  expect(await saved(page)).toEqual(before);
});

test("Android settings on an empty library: slow status, cancellation, disabled service and recovery", async ({page}) => {
  const origin = "https://ticang.example";
  await olderAndroid(page, origin);
  let requests = 0;
  const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:4189" };
  await page.route(origin + "/**", async route => {
    const request = route.request();
    expect(request.url()).toBe(origin + "/api/solve/status");
    expect(request.method()).toBe("GET");
    expect(request.postData()).toBeNull();
    requests++;
    if (requests <= 2) return route.abort();
    if (requests === 3) return route.fulfill({ headers, status: 503, json: { enabled: false } });
    if (requests === 4) return route.fulfill({ headers, json: { enabled: true } });
    if (requests === 5) return;
    await new Promise(resolve => setTimeout(resolve, 4500));
    return route.fulfill({ headers, json: { enabled: true, mode: "trial", activated: false, siteKey: "test" } });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "我的", exact: true }).tap();
  await page.getByText("云解题连接 / 激活").tap();
  await expect(page.getByText(/联网失败/)).toBeVisible();
  expect(requests).toBe(2);
  const retry = page.getByText("重试连接", { exact: true });
  await retry.tap();
  await expect(page.getByText(/服务已关闭/)).toBeVisible();
  await retry.tap();
  await expect(page.getByText(/响应格式错误/)).toBeVisible();
  await expect(page.getByLabel("云解题试用激活码")).toHaveCount(0);
  await retry.tap();
  await expect.poll(() => requests).toBe(5);
  await page.getByText("取消连接").tap();
  await expect(page.getByText("已取消连接")).toBeVisible();
  await retry.tap();
  await expect(page.getByText("正在连接云解题…")).toBeVisible();
  await expect(page.getByLabel("云解题试用激活码")).toBeVisible({ timeout: 8000 });
  expect(requests).toBe(6);
});

test("Android status timeout retries once, retains image and permits manual recovery", async ({page}) => {
  const origin = "https://ticang.example";
  await olderAndroid(page, origin);
  await page.addInitScript(() => {
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 31_000 ? 2500 : ms, ...args);
  });
  let requests = 0;
  await page.route(origin + "/**", route => {
    expect(route.request().method()).toBe("GET");
    if (++requests <= 2) return;
    return route.fulfill({
      headers: { "Access-Control-Allow-Origin": "http://127.0.0.1:4189" },
      json: { enabled: true, mode: "trial", activated: false, siteKey: "test" },
    });
  });
  await open(page);
  const initial = await saved(page);
  await expect(page.getByText(/正在重试连接/)).toBeVisible({ timeout: 16000 });
  await expect(page.getByText(/云解题连接超时（JS 等待原生返回）/)).toBeVisible({ timeout: 16000 });
  expect(requests).toBe(2);
  await page.getByText("重试连接", { exact: true }).tap();
  await expect(page.getByLabel("云解题试用激活码")).toBeVisible();
  expect(requests).toBe(3);
  expect(await saved(page)).toEqual(initial);
});

test("unconfigured APK stays local and reports missing configuration", async ({page}) => {
  await olderAndroid(page, "");
  const requests: string[] = [];
  page.on("request", request => {
    if (request.url().includes("/api/solve")) requests.push(request.method());
  });
  await open(page);
  await expect(page.getByText(/未配置云解题/)).toBeVisible();
  await expect(page.getByLabel("正确答案")).toBeEditable();
  expect(requests).toEqual([]);
});

test("activation from settings never automatically resubmits a failed POST", async ({page}) => {
  const origin = "https://ticang.example";
  await olderAndroid(page, origin);
  const headers = { "Access-Control-Allow-Origin": "http://127.0.0.1:4189" };
  let posts = 0;
  await page.route(origin + "/api/solve/status", route => route.fulfill({
    headers, json: { enabled: true, mode: "trial", activated: false, siteKey: "test" },
  }));
  await page.route(origin + "/api/solve/activate", route => {
    posts++;
    return route.abort();
  });
  await page.goto("/");
  await page.getByRole("button", { name: "我的", exact: true }).tap();
  await page.getByText("云解题连接 / 激活").tap();
  await page.getByLabel("云解题试用激活码").fill("cd".repeat(32));
  await page.getByText("激活云解题试用").tap();
  await expect(page.getByText(/联网失败/)).toBeVisible();
  expect(posts).toBe(1);
});

test("status diagnostic excludes stored trial, distinguishes native and bridge timeout and copies only the report", async ({page, context}) => {
  const origin = "https://ticang.example";
  await olderAndroid(page, origin);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.addInitScript(api => {
    localStorage.setItem("ticang.solve-trial:" + api, "a".repeat(64));
    const schedule = window.setTimeout.bind(window);
    window.setTimeout = (fn, ms, ...args) => schedule(fn, ms === 31_000 ? 1800 : ms, ...args);
    let probes = 0;
    Object.assign(window, {
      mockTransport: async (method: string, input: {op?: string}) => {
        if (method === "abortExchange") return;
        if (input.op === "status") throw Error("TIMEOUT");
        if (input.op !== "diagnose" || Object.keys(input).sort().join() !== "id,op") throw Error("INVALID");
        if (++probes === 1) return {
          returnedAt: Date.now() - 1,
          summary: "SDK=31 net=WiFi+VPN proxy=yes route=HTTP DNS-IP=4+6 TCP-IP=6 DNS=2 TCP=3 TLS=15000 code=- native=15005 result=NATIVE_TIMEOUT@TLS",
        };
        return new Promise(() => {});
      },
    });
  }, origin);
  await page.goto("/");
  await page.getByRole("button", { name: "我的", exact: true }).tap();
  await page.getByText("云解题连接 / 激活").tap();
  await expect(page.getByText(/云解题连接超时（原生网络）/)).toBeVisible();
  await expect(page.getByText("运行连接诊断")).not.toBeVisible();
  await page.locator("summary").filter({ hasText: "连接诊断" }).tap();
  const run = page.getByText("运行连接诊断");
  await run.tap();
  const report = page.locator(".solve-report");
  await expect(report).toContainText("NATIVE_TIMEOUT@TLS");
  await page.getByText("复制诊断报告").tap();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toBe(await report.textContent());
  expect(copied).not.toContain("a".repeat(64));
  await run.tap();
  await page.getByText("取消诊断").tap();
  await expect(report).toHaveCount(0);
  await run.tap();
  await expect(report).toContainText("JS_DEADLINE");
});
