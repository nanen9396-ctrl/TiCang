import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

export const button = (page: Page, name: string) => page.getByRole("button", {name, exact: true});
const current = (page: Page) => page.getByTestId("flow-current");
async function choose(page: Page, target: string, subject: string) {
  await expect(current(page).getByText("使用这个题库")).toBeVisible();
  await current(page).locator(".choice-chip").filter({hasText:target}).tap();
  await button(page, subject).tap();
  await button(page, "使用这个题库").tap();
  await expect(page.getByRole("dialog")).toContainText(subject);
}

async function scan(page: Page, line: string) {
  const png = await page.evaluate(text => {
    const canvas = document.createElement("canvas");
    canvas.width = 1100;
    canvas.height = 330;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, 1100, 330);
    ctx.fillStyle = "black";
    ctx.font = "64px sans-serif";
    ctx.fillText("Solve: x + 2 = 5", 40, 120);
    ctx.fillStyle = "red";
    ctx.fillText(text, 40, 240);
    return canvas.toDataURL().split(",")[1];
  }, line);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("dialog").getByText("从相册选择").tap();
  await (await chooser).setFiles({name: "math.png", mimeType:"image/png", buffer:Buffer.from(png,"base64")});
  await button(page, "开始识别").tap();
  await expect(page.getByLabel("识别结果")).toHaveValue(/Solve/i,{timeout:30000});
  console.log(line, await page.getByLabel("识别结果").inputValue());
  await button(page, "保存错题").tap();
  await expect(page.locator(".toast")).toContainText("已录入");
  await expect(page.locator(".confirm-page")).toHaveCount(0);
}

async function records(page: Page) {
  return page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>(resolve => {
      const req = indexedDB.open("wrongbook");
      req.onsuccess = () => resolve(req.result);
    });
    const req = db.transaction("questions").objectStore("questions").getAll();
    const rows = await new Promise<any[]>(resolve => { req.onsuccess = () => resolve(req.result); });
    db.close();
    return Promise.all(rows.map(async ({image, ...q}) => ({...q, bytes: image.size,
      digest: Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await image.arrayBuffer())))})));
  });
}

test("P0 2–6 direct capture, corrections, review, historical cleanup and exact restore", async ({page,context}, info) => {
  page.on("dialog", dialog => dialog.accept());
  page.on("pageerror", e => console.log(e.message));
  await page.goto("/");
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  await context.setOffline(true);
  await page.reload();
  await page.locator(".fab").tap();
  await choose(page, "大学课程", "高等数学");
  await scan(page,"x = 3");
  for (const line of ["abc", "x = 7"]) {
    await page.locator(".fab").tap();
    await scan(page,line);
  }
  expect((await records(page)).filter(q=>q.target==="大学课程" && q.subject==="高等数学")).toHaveLength(3);
  await page.locator(".fab").tap();
  await page.getByRole("dialog").getByText(/切换/).tap();
  await choose(page, "高中课程", "物理");
  await scan(page,"订正答案：3");
  const rows = await records(page);
  expect(rows).toHaveLength(4);
  expect(rows.filter(q=>q.target==="大学课程" && !q.answer)).toHaveLength(3);
  expect(rows.find(q=>q.target==="高中课程")).toMatchObject({subject:"物理",answer:"3",source:"原图已改正答案"});
  await expect(page.getByText("0 待处理")).toBeVisible();
  await button(page,"开始复习").tap();
  await expect(current(page).getByAltText("原题图片")).toBeVisible();
  await expect(current(page)).not.toContainText("Solve");
  await page.screenshot({animations:"disabled",path: info.outputPath("front.png")});
  await button(page,"显示答案").tap();
  await expect(current(page)).toContainText("原图已改正答案");
  await page.screenshot({animations:"disabled",path: info.outputPath("back.png")});
  await button(page,"还没掌握").tap();
  await expect(current(page)).toContainText("2 / 4");
  await button(page,"退出复习").tap();
  await button(page,"我的").tap();
  await page.getByText("数据管理").tap();
  const legacy = [1,2,3].map(n=>({id:String(n),prompt:"旧题"+n,answer:"",target:"待分类",subject:"待分类",
    questionType:"解答题",note:"",createdAt:new Date().toISOString(),image:null}));
  await page.getByTestId("backup-input").setInputFiles({name:"legacy.ticang.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({format:"ticang",version:1,exportedAt:new Date().toISOString(),questions:legacy}))});
  await expect(current(page)).toContainText("新增 3 道");
  await page.reload();
  await button(page,"待分类").tap();
  for (const n of [3,2,1]) {
    await expect(current(page).locator(".q-card")).toHaveCount(n);
    await current(page).locator(".q-card").first().tap();
    await button(page,"大学课程").tap();
    await button(page,"英语").tap();
    await button(page,"保存修改").tap();
  }
  await expect(page.getByText("这个题库暂时是空的")).toBeVisible();
  const saved = await records(page);
  expect(saved).toHaveLength(7);
  expect(saved.filter(q=>q.subject==="英语")).toHaveLength(3);
  await page.reload();
  await button(page,"我的").tap();
  await page.getByText("数据管理").tap();
  await button(page,"生成完整备份").tap();
  const download = page.waitForEvent("download");
  await button(page,"分享或下载").tap();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/\.ticang\.json$/);
  await button(page,"清空全部题库").tap();
  await expect(current(page)).toContainText("当前共 0 道");
  await page.getByTestId("backup-input").setInputFiles({name:file.suggestedFilename(), mimeType:"application/json",
    buffer:readFileSync(await file.path())});
  await expect(current(page)).toContainText("新增 7 道");
  expect(await records(page)).toEqual(saved);
  await page.screenshot({animations:"disabled",path:info.outputPath("restore.png")});
});
