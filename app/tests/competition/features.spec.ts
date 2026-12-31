import { test, expect, type Page } from "@playwright/test";

const button = (page: Page, name: string) => page.getByRole("button", {name, exact:true});
async function fixture(page: Page) {
  await page.goto("/");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  const image = await page.evaluate(async () => {
    const bytes = await (await fetch("/examples/print.png")).arrayBuffer();
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
  });
  const day = (offset: number) => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    d.setHours(0,0,0,0);
    return d.toISOString();
  };
  const questions = [[],[false],[true],[true,true,true]].map((history,i) => ({
    id: String(i), prompt: "方程求解 " + i, answer: i ? "三角函数" : "", subject:i === 2 ? "物理" : "高等数学",
    target:"大学课程", questionType:"解答题", note:"", createdAt:day(-12), image:{type:"image/png",base64:image},
    reviews:history.map((mastered,j)=>({at:day((j+1-history.length)*4),mastered})),
  }));
  await button(page,"我的").tap();
  await page.getByText("数据管理").tap();
  await page.getByTestId("backup-input").setInputFiles({name:"fixture.ticang.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({format:"ticang",version:1,exportedAt:new Date().toISOString(),questions}))});
  await expect(page.getByText(/新增 4 道/)).toBeVisible();
  await page.context().setOffline(true);
  await page.reload();
}

test("P0 7 offline search and practice", async ({page}, info) => {
  await fixture(page);
  await page.getByLabel("搜索题库").fill("三角");
  await expect(page.locator("mark")).toHaveCount(3);
  await page.getByLabel("筛选科目").selectOption("高等数学");
  await expect(page.locator("mark")).toHaveCount(2);
  await page.getByLabel("搜索题库").blur();
  await page.locator("mark").first().scrollIntoViewIfNeeded();
  await page.screenshot({animations:"disabled",path:info.outputPath("search.png")});
  await button(page,"同类题").first().tap();
  await expect(page.getByText(/同科目/).first()).toBeVisible();
  await page.getByText(/连同原题/).tap();
  await expect(page.locator(".rev-progress")).toContainText("1 / 4");
  await expect(page.locator(".flash")).not.toContainText("方程");
  await button(page,"显示答案").tap();
  await expect(page.locator(".flash")).toContainText("答案待生成");
  await page.locator("summary").tap();
  await button(page,"计算失误").tap();
  await button(page,"还没掌握").tap();
  await expect(page.locator(".rev-progress")).toContainText("2 / 4");
  await page.reload();
  await page.getByLabel("搜索题库").fill("计算失误");
  await expect(page.locator("mark")).toHaveCount(1);
  await page.getByLabel("搜索题库").blur();
  await button(page,"今天到期").tap();
  await expect(page.getByText("没有匹配的题目")).toBeVisible();
  await button(page,"放宽筛选").tap();
  await page.getByText(/复习这批/).tap();
  await expect(page.locator(".rev-progress")).toContainText("1 / 4");
});

test("P0 8 plan groups, persistence, demotion", async ({page},info) => {
  await fixture(page);
  const open = async () => {
    await button(page,"复习").tap();
    await page.locator(".plan-row").first().tap();
    await expect(page.locator(".paper")).toBeVisible();
  };
  await open();
  await expect(page.locator("section h3")).toHaveText(["明天到期 · 1 道","未来7天内到期（含明天） · 2 道","已掌握 · 1 道"]);
  await expect(page.locator(".result")).toHaveCount(4);
  await page.getByLabel("我的复习计划").fill("明天重做一次");
  await page.reload();
  await open();
  await expect(page.getByLabel("我的复习计划")).toHaveValue("明天重做一次");
  await expect(page.getByTestId("flow-current")).toHaveCSS("transform", "none");
  await page.screenshot({animations:"disabled",path:info.outputPath("plan.png")});
  await button(page,"打回没掌握").tap();
  await expect(page.locator("section h3")).toHaveText(["明天到期 · 2 道","未来7天内到期（含明天） · 3 道","已掌握 · 0 道"]);
  await button(page,"清空便签").tap();
  await page.reload();
  await open();
  await expect(page.getByLabel("我的复习计划")).toHaveValue("");
  await expect(page.locator(".result")).toHaveCount(5);
  await button(page,"组队复习").first().tap();
  await expect(page.locator(".flash img")).toBeVisible();
});

test("P0 9 fresh mobile demo under 90s", async ({page},info) => {
  const start = Date.now();
  await page.goto("/");
  await page.locator(".capture").tap();
  await button(page,"高等数学").tap();
  await page.locator(".choice-chip").filter({hasText:"大学课程"}).tap();
  await button(page,"使用这个题库").tap();
  await button(page,"示例 · 印刷订正题").tap();
  await button(page,"开始识别").tap();
  await expect(page.getByLabel("识别结果")).toHaveValue(/Solve/i,{timeout:30000});
  await page.screenshot({animations:"disabled",path:info.outputPath("ocr.png")});
  await button(page,"保存错题").tap();
  await expect(page.locator(".confirm-page")).toHaveCount(0);
  await button(page,"开始复习").tap();
  await expect(page.locator(".flash img")).toBeVisible();
  await button(page,"显示答案").tap();
  await expect(page.locator(".flash")).toContainText("原图已改正答案");
  await button(page,"还没掌握").tap();
  await page.getByText(/复习计划 · 模拟/).tap();
  await button(page,"模拟明天再次到期").tap();
  await expect(page.getByText("模拟明天 · 新到期 1 道")).toBeVisible();
  await page.screenshot({animations:"disabled",path:info.outputPath("tomorrow.png")});
  console.log("elapsed ms", Date.now()-start);
  expect(Date.now()-start).toBeLessThan(90000);
});

test("P0 10–12 daily quote sync, persistent fold and themes", async ({page},info) => {
  await page.goto("/");
  const motto = page.locator(".motto");
  const first = await motto.innerText();
  await expect(page.locator(".recent")).toHaveAttribute("aria-expanded","false");
  await page.locator(".recent svg").tap();
  await expect(page.getByText("还没有录入错题")).toBeInViewport();
  await button(page,"我的").tap();
  await expect(motto).toHaveText(first);
  await button(page,"换一句").tap();
  const next = await motto.innerText();
  expect(next).not.toBe(first);
  await page.reload();
  await expect(motto).toHaveText(next);
  await expect(page.locator(".recent")).toHaveAttribute("aria-expanded","true");
  await page.locator(".recent").tap();
  await page.reload();
  await expect(page.locator(".recent")).toHaveAttribute("aria-expanded","false");
  for (const colorScheme of ["light","dark"] as const) {
    await page.emulateMedia({colorScheme, reducedMotion:"reduce"});
    await expect(page.locator(".recent-list")).toHaveCSS("transition-duration","0s");
    await page.screenshot({animations:"disabled",path:info.outputPath(colorScheme+".png")});
  }
});

test("P0 1 formula fallback keeps pixels after reread and manual correction", async ({page},info) => {
  await page.goto("/");
  await page.locator(".fab").tap();
  await button(page,"高等数学").tap();
  await page.locator(".choice-chip").filter({hasText:"大学课程"}).tap();
  await button(page,"使用这个题库").tap();
  await button(page,"示例 · 公式题").tap();
  await button(page,"开始识别").tap();
  const field = page.getByLabel("识别结果");
  await expect(field).toBeVisible({timeout:30000});
  console.log("formula OCR", await field.inputValue());
  await expect(page.getByText("公式 / 手写可能出错，请对照原图修正")).toBeVisible();
  await button(page,"清空并重识整图").tap();
  await expect(field).toBeEnabled({timeout:30000});
  await field.fill("手改定积分题");
  const keyboard = page.getByTestId("keyboard-dock");
  await expect(keyboard).toHaveAttribute("data-visible", "true");
  await field.blur();
  await expect(keyboard).toHaveAttribute("data-visible", "false");
  await expect.poll(() => keyboard.evaluate(element => {
    const offset = new DOMMatrixReadOnly(getComputedStyle(element).transform).m42;
    return offset >= element.offsetHeight - 1;
  })).toBe(true);
  await button(page,"保存错题").tap();
  await expect(page.locator(".confirm-page")).toHaveCount(0);
  await button(page,"开始复习").tap();
  await expect(page.locator(".flash img")).toHaveJSProperty("naturalWidth",1100);
  await expect(page.locator(".flash")).not.toContainText("手改定积分题");
  await button(page,"显示答案").tap();
  await expect(page.locator(".flash")).toContainText("手改定积分题");
  await expect(page.locator(".flash")).toContainText("答案待生成");
  await page.screenshot({animations:"disabled",path:info.outputPath("formula.png")});
});
