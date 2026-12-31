import { test, expect } from "@playwright/test";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, resolve, sep } from "node:path";
import type { AddressInfo } from "node:net";

test("cached shell reports a failed first install, retries and opens offline using the verified bytes", async ({page, context}, info) => {
  const root = resolve("dist/client");
  const types: Record<string,string> = {
    ".html": "text/html", ".js": "text/javascript", ".json": "application/json", ".css": "text/css",
    ".wasm": "application/wasm", ".png": "image/png", ".svg": "image/svg+xml",
  };
  let blockModel = true;
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? "/", "http://localhost").pathname;
    if (path === "/index.html") {
      res.writeHead(307, { Location: "/" }).end();
      return;
    }
    if (blockModel && path.endsWith("/chi_sim.traineddata")) {
      res.writeHead(503).end();
      return;
    }
    const file = resolve(root, "." + (path === "/" ? "/index.html" : path));
    if (!file.startsWith(root + sep)) { res.writeHead(404).end(); return; }
    try {
      const contents = await readFile(file);
      res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" }).end(contents);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  try {
    await page.goto("http://127.0.0.1:" + (server.address() as AddressInfo).port);
    const retry = page.getByRole("button", { name: "重试离线准备" });
    await expect(retry).toBeVisible({ timeout: 25_000 });
    expect(await page.evaluate(() => navigator.serviceWorker.controller)).toBeNull();
    await page.screenshot({ path: info.outputPath("offline-failed.png"), animations: "disabled" });
    blockModel = false;
    await retry.tap();
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => null));
    await page.getByRole("button", { name: "我的", exact:true }).tap();
    await expect(page.getByText(/离线资源已就绪 · 20\.\d MiB/)).toBeVisible();
    const inventory = await page.evaluate(async () => {
      const name = (await caches.keys()).find(key => key.startsWith("ticang-"))!;
      const cache = await caches.open(name);
      const entries = await cache.keys();
      const manifest = await (await cache.match("/offline-info.json"))!.json();
      let bytes = 0, ocrBytes = 0;
      for (const entry of entries) {
        const path = new URL(entry.url).pathname;
        if (path === "/offline-info.json") continue;
        const count = (await (await cache.match(entry))!.arrayBuffer()).byteLength;
        bytes += count;
        if (path.startsWith("/ocr/")) ocrBytes += count;
      }
      return { manifest, bytes, ocrBytes, files: entries.length - 1 };
    });
    expect(inventory.manifest).toEqual({ bytes: inventory.bytes, ocrBytes: inventory.ocrBytes, files: inventory.files });
    console.log("offline inventory", inventory);
    await context.setOffline(true);
    await page.reload();
    await expect(page.locator(".capture")).toBeVisible();
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
});

test("64-image list stays paged, thumbnails lazy, bulk review count complete and midnight rebuckets an open plan", async ({ page }, info) => {
  const start = new Date(2027, 0, 1, 23, 59, 0);
  await page.clock.install({ time: start });
  await page.goto("/");
  const image = await page.evaluate(async () => {
    const data = await (await fetch("/examples/print.png")).arrayBuffer();
    return btoa(String.fromCharCode(...new Uint8Array(data)));
  });
  const time = (day: number) => new Date(2027, 0, day, 12).toISOString();
  const rows = Array.from({ length:64 }, (_, i) => ({
    id: "followup-" + i, prompt: "几何习题 " + i, answer: "", note: "", target: "大学课程",
    subject: "高等数学", questionType: "解答题", createdAt: time(-4),
    image: { type: "image/png", base64: image },
    reviews: i === 0 ? [{ at: time(1), mastered: false }] : i === 1 ?
      [{ at: time(-3), mastered: true }, { at: time(-1), mastered: true }] : [],
  }));
  await page.getByRole("button", { name: "我的", exact: true }).tap();
  await page.getByText("数据管理").tap();
  await page.getByTestId("backup-input").setInputFiles({ name: "followup.ticang.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ format: "ticang", version: 1, exportedAt: start.toISOString(), questions: rows })) });
  await expect(page.getByText(/新增 64 道/)).toBeVisible();
  await page.reload();
  const search = page.getByLabel("搜索题库");
  await search.fill("几何习题");
  await search.blur();
  await expect(page.locator(".result .thumb")).toHaveCount(30);
  await page.screenshot({ path: info.outputPath("long-list.png"), animations: "disabled" });
  await expect(page.locator(".result .thumb").first()).toHaveAttribute("loading", "lazy");
  await expect(page.getByText("复习这批 · 64 道")).toBeVisible();
  await page.getByRole("button", { name: /加载更多 · 已显示 30/ }).tap();
  await expect(page.locator(".result .thumb")).toHaveCount(60);
  await page.getByRole("button", { name: /加载更多 · 已显示 60/ }).tap();
  await expect(page.locator(".result .thumb")).toHaveCount(64);
  await page.getByRole("button", { name: "复习", exact:true }).tap();
  await page.locator(".plan-row").first().tap();
  await expect(page.getByRole("heading", { name: "明天到期 · 1 道" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "未来7天内到期（含明天） · 2 道" })).toBeVisible();
  await page.clock.fastForward(70_000);
  await expect(page.getByRole("heading", { name: "明天到期 · 1 道" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "未来7天内到期（含明天） · 1 道" })).toBeVisible();
  await expect(page.getByTestId("flow-current").locator(".result")).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("midnight.png"), animations:"disabled" });
});

test.describe("without service worker", () => {
test.use({ serviceWorkers: "block" });
test("an OCR load failure can save just the original, alternative answer and LaTeX without duplicate records", async ({page, context}, info) => {
  await context.route("**/ocr/v1/lang/chi_sim.traineddata", route => route.abort());
  await page.goto("/");
  await page.locator(".fab").tap();
  await page.getByRole("button", { name: "高等数学", exact:true }).tap();
  await page.locator(".choice-chip").filter({hasText:"大学课程"}).tap();
  await page.getByRole("button", { name: "使用这个题库" }).tap();
  await page.getByRole("button", { name: "示例 · 公式题" }).tap();
  await page.getByRole("button", { name: "开始识别" }).tap();
  await expect(page.getByText("识别失败，请重试或手动录入")).toBeVisible({ timeout: 25_000 });
  await page.getByRole("button", { name: "仅保留原图…" }).tap();
  await expect(page.getByLabel("识别结果")).toHaveValue("");
  await page.getByText("手写题试答与 LaTeX 备注（选填）").tap();
  await page.getByLabel("我的试答").fill("我的计算过程");
  await page.getByLabel("LaTeX 备注").fill(String.raw`\int_0^1 x^2\,dx`);
  await page.getByLabel("LaTeX 备注").blur();
  await page.getByRole("button", { name: "保存错题" }).evaluate(button => { button.click(); button.click(); });
  await expect(page.locator(".confirm-page")).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("共 1 道")).toBeVisible();
  await page.getByRole("button", { name: "开始复习" }).tap();
  await expect(page.locator(".flash img")).toHaveJSProperty("naturalWidth", 1100);
  await page.getByRole("button", { name: "显示答案" }).tap();
  await expect(page.locator(".flash")).toContainText("答案待生成");
  await expect(page.getByText("我的试答 · 我的计算过程")).toBeVisible();
  await expect(page.locator(".local-math-source")).toHaveText(String.raw`\int_0^1 x^2\,dx`);
  await page.screenshot({ path: info.outputPath("formula-restore.png"), animations:"disabled" });
});

});

test("real formula OCR shows low-confidence characters and adjustment preview preserves the original", async ({ page }, info) => {
  await page.goto("/");
  await page.locator(".capture").tap();
  await page.getByRole("button", { name: "高等数学", exact: true }).tap();
  await page.locator(".choice-chip").filter({ hasText: "大学课程" }).tap();
  await page.getByRole("button", { name: "使用这个题库" }).tap();
  await page.getByRole("button", { name: "示例 · 公式题" }).tap();
  const original = page.getByAltText("待识别题目");
  await expect(original).toHaveJSProperty("naturalWidth", 1100);
  const selection = page.getByRole("button", { name: /右下角/ });
  await selection.focus();
  await page.keyboard.press("ArrowLeft");
  await page.getByText("调整识别图", { exact: true }).tap();
  await page.getByRole("button", { name: "增强对比度" }).tap();
  await page.getByRole("button", { name: "放大裁框像素" }).tap();
  const angle = page.getByRole("slider");
  await angle.focus();
  await page.keyboard.press("ArrowRight");
  await expect(angle).toHaveValue("1");
  await page.getByRole("button", { name: "预览识别范围" }).tap();
  await expect(page.getByAltText("识别调整预览")).toBeVisible();
  await expect(page.getByAltText("识别调整预览")).not.toHaveJSProperty("naturalWidth", 1100);
  await page.screenshot({ path: info.outputPath("adjustments.png"), animations: "disabled" });
  await page.getByRole("button", { name: "开始识别" }).tap();
  await expect(page.getByLabel("识别结果")).not.toHaveValue("", { timeout: 30_000 });
  await expect(page.locator(".ocr-transcription mark").first()).toBeVisible();
  await page.locator(".ocr-transcription").scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("confidence.png"), animations: "disabled" });
  await page.getByRole("button", { name: "保存错题" }).tap();
  await expect(page.locator(".confirm-page")).toHaveCount(0);
  await page.getByRole("button", { name: "开始复习" }).tap();
  await expect(page.locator(".flash img")).toHaveJSProperty("naturalWidth", 1100);
  await page.getByRole("button", { name: "显示答案" }).tap();
  await expect(page.locator(".flash")).toContainText("答案待生成");
});
