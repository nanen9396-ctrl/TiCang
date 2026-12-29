import { expect, test, type Page } from "@playwright/test";
import { readFileSync, mkdirSync } from "node:fs";
import path from "node:path";

// These tests resume a previously selected bank. First-run selection is covered in competition/core.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("ticang.bank", JSON.stringify({ target: "大学课程", subject: "高等数学" }));
  });
});

test.beforeEach(async ({ context }) => {
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    return /^https?:$/.test(url.protocol) && url.hostname !== "127.0.0.1"
      ? route.abort() : route.continue();
  });
});

test("new manual question enters the chosen bank and grading survives reload", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await expect(page.getByRole("button", { name: "拍照录入", exact: true })).toBeVisible();
  await page.locator(".fab").click({ timeout: 3000 });
  await page.getByRole("button", { name: /手动输入/ }).click();
  await page.getByLabel("识别结果").fill("本地复习验收题");
  await page.getByRole("button", { name: "保存错题" }).click();
  await expect(page.locator(".toast")).toContainText("已录入 · 大学课程");
  await expect(page.locator(".confirm-page")).toHaveCount(0);
  await expect(page.getByText("0 待处理")).toBeVisible();
  await expect(page.locator(".sec-head").first()).toContainText("共 1 道");
  await expect(page.locator(".q-card").first()).toContainText("本地复习验收题");
  await page.locator(".recent").click();
  await page.locator(".q-card").first().click();
  await expect(page.locator(".ov-head h2")).toHaveText("大学课程");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.getByRole("button", { name: "开始复习" }).click();
  await expect(page.locator(".flash").getByText("答案待生成")).toHaveCount(0);
  await page.getByRole("button", { name: "显示答案" }).click();
  await expect(page.locator(".flash").getByText("答案待生成")).toBeVisible();
  await page.getByRole("button", { name: "已掌握", exact: true }).click();
  await expect(page.getByText("今日复习完成", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "回到首页" }).click();
  await expect(page.getByLabel("今日复习进度")).toContainText("100%");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("今日复习进度")).toContainText("100%");
  await page.getByRole("button", { name: "数据", exact: true }).click();
  await expect(page.getByRole("heading", { name: "学习数据" })).toBeVisible();
  await expect(page.getByRole("img", { name: /今天：1 道/ })).toBeVisible();
});

test("completion includes today's self-assessments before a reload", async ({ page }) => {
  await seedVisualQuestions(page);
  await page.getByRole("button", { name: "开始复习" }).click();
  await page.getByRole("button", { name: "显示答案" }).click();
  await page.getByRole("button", { name: "已掌握", exact: true }).click();
  await expect(page.locator(".rev-progress")).toContainText("2 / 4");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("今日复习进度")).toContainText("25%");
  await page.getByRole("button", { name: "开始复习" }).click();
  for (let remaining = 3; remaining > 0; remaining--) {
    await page.getByRole("button", { name: "显示答案" }).click();
    await page.getByRole("button", { name: "还没掌握", exact: true }).click();
  }
  await expect(page.locator(".rev-done")).toContainText("4 道全部过了一遍，其中 1 道自评已掌握，3 道明天再出现。");
  await page.getByRole("button", { name: "回到首页" }).click();
  await expect(page.getByLabel("今日复习进度")).toContainText("100%");
});

test("a failed review write neither advances nor disappears on exit", async ({ page }) => {
  await seedVisualQuestions(page);
  await page.getByRole("button", { name: "开始复习" }).click();
  await page.getByRole("button", { name: "显示答案" }).click();
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      const request = original.apply(this, args);
      this.transaction.abort();
      IDBObjectStore.prototype.put = original;
      return request;
    };
  });
  await page.getByRole("button", { name: "已掌握", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("自评未保存，请重试。");
  await expect(page.locator(".rev-progress")).toContainText("1 / 4");
  await page.getByRole("button", { name: "退出复习" }).click();
  await expect(page.locator(".toast")).toHaveText("自评未保存，请重试。");
  await expect(page.getByLabel("今日复习进度")).toContainText("0%");
});

test("a session crossing midnight offers the newly due questions", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 10, 16, 23, 56));
  await seedVisualQuestions(page);
  await page.getByRole("button", { name: "开始复习" }).click();
  for (let index = 0; index < 4; index++) {
    if (index === 3) await page.clock.setFixedTime(new Date(2026, 10, 17, 0, 1));
    await page.getByRole("button", { name: "显示答案" }).click();
    await page.getByRole("button", { name: "还没掌握", exact: true }).click();
  }
  await expect(page.locator(".rev-done")).toContainText("还有 3 道");
  await page.getByRole("button", { name: "继续复习" }).click();
  await expect(page.locator(".rev-progress")).toContainText("1 / 3");
  await expect(page.getByRole("button", { name: "显示答案" })).toBeVisible();
  await page.getByRole("button", { name: "退出复习" }).click();
  await expect(page.getByLabel("今日复习进度")).toContainText("25%");
});

test("opening home uses the local hour and keeps the daily motto", async ({ page }) => {
  const messages = new Set<string>();
  const greetings = [[3, "夜深了"], [8, "早上好"], [12, "中午好"], [16, "下午好"], [21, "晚上好"]] as const;
  for (const [hour, text] of greetings) {
    await page.clock.setFixedTime(new Date(2026, 10, 16, hour));
    await page.goto("/", { waitUntil: "domcontentloaded" });
    await expect(page.locator(".home-head h1")).toHaveText(`${text}，题仓用户`);
    messages.add(await page.locator(".motto").innerText());
  }
  expect(messages.size).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem("ticang.profile"))).toBeNull();
});

async function seedVisualQuestions(page: Page) {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  await page.evaluate(async () => {
    // Test-only synthetic records; production must never seed a demonstration library.
    const store = await import("/src/wrongbook-store.ts");
    const now = new Date();
    const targets = ["考研数学", "公务员考试", "高中课程", "大学课程"];
    for (let i = 0; i < targets.length; i++) await store.addQuestion({
      id: "visual-" + i, prompt: "验证题 " + (i + 1) + "：请写出解题步骤。",
      answer: "参考答案 " + (i + 1), target: targets[i], subject: "测试科目",
      questionType: "解答题", note: "", createdAt: now.toISOString(), image: new Blob(),
    });
  });
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(".sec-head").first()).toContainText("共 4 道");
}

test("all six category cards and details agree, and returning from a tab resets scroll", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await seedVisualQuestions(page);
  const categories = page.locator(".ticang .cat");
  const counts = [1, 1, 1, 1, 0, 4];
  for (const [index, count] of counts.entries()) {
    const category = categories.nth(index);
    const title = await category.getAttribute("aria-label");
    await expect(category).toContainText(`${count} 道题`);
    await expect(category).toContainText(count ? `待复习 ${count}` : "无待复习");
    await category.click();
    await expect(page.locator(".ov-head h2")).toHaveText(title!);
    await expect(page.locator(".stat-cell b")).toHaveText([String(count), String(count), "0%"]);
    await expect(page.getByTestId("flow-current").locator(".q-card")).toHaveCount(count);
    if (index < 4) {
      const tag = page.getByTestId("flow-current").locator(".q-card .tag");
      await expect(tag).toHaveClass(`tag ${["blue", "teal", "amber", "blue"][index]}`);
    }
    await page.getByRole("button", { name: "返回", exact: true }).click();
    await expect(page.locator(".stat-strip")).toHaveCount(0);
  }
  await expect(categories.first().locator(".ic svg path")).toHaveAttribute("d", "M18 5H7l6 7-6 7h11");
  await expect(categories.nth(4).locator(".bar i")).toHaveCSS("background-color", "rgb(224, 82, 45)");
  await expect(page.locator(".ring-fg")).toHaveCSS("transition-duration", "0s");
  await expect(page.locator(".ring-label b")).toHaveCSS("font-variant-numeric", "tabular-nums");
  const viewport = page.locator(".ticang .mobile-scroll");
  await viewport.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  expect(await viewport.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await page.getByLabel("本地昵称").fill("学员");
  await page.getByLabel("每日复习目标").fill("15");
  await page.getByLabel("每日复习目标").blur();
  await expect(page.getByTestId("keyboard-dock")).toHaveAttribute("data-visible", "false");
  await page.getByRole("button", { name: "题库", exact: true }).click();
  expect(await viewport.evaluate((element) => element.scrollTop)).toBe(0);
  await expect(page.locator(".home-head h1")).toContainText("，学员");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.locator(".home-head h1")).toContainText("，学员");
  await page.getByRole("button", { name: "数据", exact: true }).click();
  await expect(page.getByRole("img", { name: /今天：0 道/ })).toContainText("目标 15");
  await expect(page.locator(".chart rect[fill='var(--accent)'][height='0']")).toHaveCount(7);
});

test("custom category mastery and recent cards use the same classification", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const store = await import("/src/wrongbook-store.ts");
    const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
    await store.addQuestion({
      id: "custom-exam", prompt: "自建分类验收", answer: "参考答案", target: "教师资格证",
      subject: "教育学", questionType: "解答题", note: "", image: new Blob(), createdAt: daysAgo(9),
      reviews: [8, 6, 2].map(days => ({ at: daysAgo(days), mastered: true })),
    });
  });
  await page.reload();
  await expect(page.getByRole("button", { name: "教师资格证" }).locator(".bar")).toHaveAttribute("aria-label", "掌握率 100%");
  await page.getByRole("button", { name: "数据", exact: true }).click();
  await expect(page.locator(".subject-row").filter({ hasText: "教师资格证" })).toContainText("100%");
  await page.getByRole("button", { name: "题库", exact: true }).click();
  await page.locator(".recent").click();
  await page.locator(".q-card").first().click();
  await expect(page.locator(".ov-head h2")).toHaveText("教师资格证");
});

test("camera and album sheet actions open their respective real selectors", async ({ page }) => {
  await page.goto("/", { waitUntil: "domcontentloaded" });
  for (const [action, id] of [[/拍照录入/, "home-camera-input"], [/从相册选择/, "home-gallery-input"]] as const) {
    await page.locator(".fab").click();
    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser"),
      page.getByRole("dialog").getByRole("button", { name: action }).click(),
    ]);
    expect(await chooser.element().getAttribute("data-testid")).toBe(id);
    expect(chooser.isMultiple()).toBe(id === "home-gallery-input");
    await chooser.setFiles([]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.locator(".sec-head").first()).toContainText("共 0 道");
  }
});

test("search and navigation clear the simulated iPhone and Pixel system areas", async ({ page }) => {
  await page.goto("/");
  for (const device of ["iphone", "pixel"]) {
    if (device === "pixel") {
      await page.getByTestId("device-picker").click();
      await page.getByTestId("device-option-pixel-10").click();
    }
    const safeArea = page.getByTestId(device === "pixel" ? "android-navigation-bar" : "home-indicator");
    await expect(safeArea).toBeVisible();
    const gap = async (item: string, boundary: typeof safeArea) => {
      const first = await page.locator(item).boundingBox();
      const second = await boundary.boundingBox();
      return first && second ? second.y - first.y - first.height : -1000;
    };
    await expect.poll(() => gap(".tab.on", safeArea)).toBeGreaterThanOrEqual(-1);
    const input = page.getByLabel("搜索题库");
    await input.fill("高中");
    const keyboard = page.getByTestId("keyboard-dock");
    await expect(keyboard).toHaveAttribute("data-visible", "true");
    await expect.poll(() => keyboard.evaluate(el => new DOMMatrixReadOnly(getComputedStyle(el).transform).m42)).toBeCloseTo(0);
    await expect.poll(() => gap(".search", keyboard)).toBeGreaterThanOrEqual(-1);
    await expect(page.locator(".cat")).toHaveCount(1);
    await input.fill("");
    await input.blur();
    await expect(keyboard).toHaveAttribute("data-visible", "false");
    await page.locator(".fab").click();
    await expect.poll(() => gap(".sheet-cancel", safeArea)).toBeGreaterThanOrEqual(-1);
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("visual states, themes, category search, entry sheet and partial review", async ({ page, baseURL }) => {
  test.setTimeout(60_000);
  const evidence = path.resolve("test-results/visual");
  mkdirSync(evidence, { recursive: true });
  await page.setViewportSize({ width: 393, height: 852 });
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.route(new URL("/", baseURL).href, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, body: (await response.text()).replace('<html lang="zh-CN">', '<html lang="zh-CN" data-native-shell="true">') });
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await seedVisualQuestions(page);
  await expect(page.locator(".cat")).toHaveCount(6);
  const capture = async (state: string) => page.screenshot({ path: path.join(evidence, "app-" + state + ".png") });
  const dimensions = await page.evaluate(() => {
    const selectors = [".ring-wrap", ".capture .cam", ".fab"];
    return selectors.map((s) => { const r = document.querySelector(s)!.getBoundingClientRect(); return [r.width, r.height]; });
  });
  expect(dimensions).toEqual([[84, 84], [38, 38], [52, 52]]);
  await expect(page.locator(".home-head")).toBeVisible();
  await expect(page.locator(".status-bar")).toBeHidden();
  await expect(page.locator(".cat .c-name")).toHaveText(["考研数学", "公务员考试", "高中课程", "大学课程", "待分类", "全部错题"]);
  await expect(page.locator(".cat .bar").first()).toHaveCSS("display", "block");
  await expect(page.locator(".today")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await capture("home");
  await page.getByLabel("搜索题库").fill("公务");
  await expect(page.locator(".cat")).toHaveCount(1);
  await page.getByLabel("搜索题库").fill("不存在的题库");
  await expect(page.getByText("没有找到匹配的题库")).toBeVisible();
  await page.getByLabel("搜索题库").fill("");
  await page.getByLabel("搜索题库").blur();
  await expect(page.getByTestId("keyboard-dock")).toHaveAttribute("data-visible", "false");
  await page.getByRole("button", { name: "考研数学", exact: true }).click();
  await expect(page.locator(".stat-strip")).toContainText("题目总数");
  await capture("detail");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await expect(page.getByRole("heading", { name: "我的题库" })).toBeVisible();
  await page.getByRole("button", { name: "待分类", exact: true }).click();
  await expect(page.getByText("这个题库暂时是空的")).toBeVisible();
  await page.getByRole("button", { name: "返回", exact: true }).click();
  for (const entry of [".capture", ".quick-row button:first-child"]) {
    await page.locator(`.ticang ${entry}`).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "取消", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
  await page.locator(".fab").click();
  await expect(page.getByRole("dialog")).toContainText("录入错题");
  await capture("capture");
  await page.locator(".scrim").click({ position: { x: 20, y: 20 } });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".sec-head").first()).toContainText("共 4 道");
  await page.getByRole("button", { name: "复习", exact: true }).click();
  await expect(page.getByRole("heading", { name: "今日待复习 · 4 道" })).toBeVisible();
  await capture("review");
  await page.getByRole("button", { name: "题库", exact: true }).click();
  await page.getByRole("button", { name: "开始复习", exact: true }).click();
  await expect(page.locator(".flash")).toContainText("验证题");
  await capture("session");
  await page.getByRole("button", { name: "显示答案", exact: true }).click();
  await capture("answer");
  await page.getByRole("button", { name: "还没掌握", exact: true }).click();
  await expect(page.locator(".rev-progress")).toContainText("2 / 4");
  await page.getByRole("button", { name: "退出复习" }).click();
  await expect(page.getByLabel("今日复习进度")).toContainText("25%");
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByLabel("今日复习进度")).toContainText("25%");
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await page.getByLabel("每日复习目标").fill("4");
  await page.getByLabel("每日复习目标").blur();
  await page.getByRole("button", { name: "数据", exact: true }).click();
  await capture("data");
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.locator(".panel").first()).toHaveCSS("background-color", "rgb(22, 28, 43)");
  await capture("data-dark");
  await page.getByRole("button", { name: "题库", exact: true }).click();
  await expect(page.locator(".today")).toHaveCSS("background-color", "rgb(22, 28, 43)");
  await capture("home-dark");
  await page.getByRole("button", { name: "手动录入", exact: true }).click();
  await expect(page.locator(".confirm-page")).toHaveCSS("background-color", "rgb(12, 16, 26)");
  await expect(page.getByLabel("识别结果")).toHaveCSS("background-color", "rgb(22, 28, 43)");
  await page.getByRole("button", { name: "返回", exact: true }).click();
  await page.getByRole("button", { name: "我的", exact: true }).click();
  await expect(page.getByRole("heading", { name: "我的" })).toBeVisible();
  for (const label of await page.locator(".menu-row label").all()) {
    expect(await label.evaluate(el => el.clientHeight)).toBeLessThan(40);
  }
  await capture("me-dark");
  expect(errors).toEqual([]);

  const reference = readFileSync(path.resolve("../docs/design/ti-cang-prototype.html"), "utf8");
  await page.emulateMedia({ colorScheme: "light", reducedMotion: "reduce" });
  await page.setContent(reference, { waitUntil: "domcontentloaded" });
  await page.screenshot({ path: path.join(evidence, "reference-home.png"), animations: "disabled" });
  for (const state of ["detail", "session", "answer", "data"]) {
    if (state === "detail") await page.locator(".cat").first().click();
    if (state === "session") {
      await page.locator('[data-close="ovDetail"]').click();
      await page.locator("#btnStartReview").click();
    }
    if (state === "answer") await page.locator("#btnShowAnswer").click();
    if (state === "data") {
      await page.getByRole("button", { name: "退出复习" }).click();
      await page.locator('[data-tab="stats"]').click();
    }
    await page.screenshot({ path: path.join(evidence, "reference-" + state + ".png"), animations: "disabled" });
  }
  await page.setViewportSize({ width: 822, height: 906 });
  for (const state of ["home", "session", "answer", "detail", "data"]) {
    const panel = (kind: string, label: string) => {
      const png = readFileSync(path.join(evidence, kind + "-" + state + ".png")).toString("base64");
      return `<figure><figcaption>${label}</figcaption><img alt="${label}" width="393" height="852" src="data:image/png;base64,${png}"></figure>`;
    };
    await page.setContent(`<!doctype html><meta charset="utf-8">
      <style>body{margin:0;display:flex;justify-content:center;gap:12px;background:#eae8e0;font:14px system-ui}
      figure{margin:0}figcaption{padding:9px 0}img{display:block}</style>
      ${panel("reference", "原型 · 演示数据")}${panel("app", "改版 · 隔离本地库测试数据")}`);
    await page.screenshot({ path: path.join(evidence, "compare-" + state + ".png") });
  }
});
