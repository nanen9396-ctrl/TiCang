import { expect, test, type Page } from "@playwright/test";

// These tests resume a previously selected bank. First-run selection is covered in competition/core.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem("ticang.bank", JSON.stringify({ target: "大学课程", subject: "高等数学" }));
  });
});

async function openSyntheticPhoto(page: Page) {
  await page.route("**/src/ocr.ts*", (route) => route.fulfill({
    contentType: "application/javascript",
    body: `export function prepareQuestionOcr() {
      window.__cropWarmups = (window.__cropWarmups || 0) + 1;
      return { dispose: async () => {}, recognize: async (file) => {
        const image = await createImageBitmap(file);
        const canvas = document.createElement('canvas');
        canvas.width = image.width; canvas.height = image.height;
        const drawing = canvas.getContext('2d'); drawing.drawImage(image, 0, 0);
        const pixel = [...drawing.getImageData(0, 0, 1, 1).data];
        image.close();
        window.__cropInput = { width: canvas.width, height: canvas.height, pixel };
        return '已识别选中的题目';
      }};
    }`,
  }));
  await page.goto("/");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1000; canvas.height = 500;
    const drawing = canvas.getContext("2d")!;
    drawing.fillStyle = "#ff0000"; drawing.fillRect(0, 0, 1000, 500);
    drawing.fillStyle = "#00ff00"; drawing.fillRect(200, 100, 600, 300);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByTestId("home-gallery-input").setInputFiles({
    name: "two-regions.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
  });
  await expect(page.getByTestId("crop-surface")).toBeVisible();
  await expect(page.getByTestId("flow-current")).toHaveCSS("transform", "none");
  await expect.poll(() => page.evaluate(() => (window as any).__cropWarmups)).toBe(1);
}

test("crop selection recognizes actual pixels while saving the intact original", async ({ page }) => {
  await openSyntheticPhoto(page);
  const box = (await page.getByTestId("crop-surface").boundingBox())!;
  await page.mouse.move(box.x + box.width * .25, box.y + box.height * .25);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * .75, box.y + box.height * .75, { steps: 8 });
  await page.mouse.up();
  await page.getByRole("button", { name: "开始识别", exact: true }).click();
  await expect(page.getByLabel("识别结果")).toHaveValue("已识别选中的题目");
  const input = await page.evaluate(() => (window as any).__cropInput);
  expect(input.width).toBeCloseTo(500, -1);
  expect(input.height).toBeCloseTo(250, -1);
  expect(input.pixel).toEqual([0, 255, 0, 255]);
  await page.getByRole("button", { name: "保存错题", exact: true }).click();
  const saved = await page.evaluate(async () => {
    const { listQuestions } = await import("/src/wrongbook-store.ts");
    const [question] = await listQuestions();
    const image = await createImageBitmap(question.image);
    const result = { width: image.width, height: image.height };
    image.close();
    return result;
  });
  expect(saved).toEqual({ width: 1000, height: 500 });
});

test("keyboard corner adjustment and whole-image reset keep manual entry available", async ({ page }) => {
  await openSyntheticPhoto(page);
  const corner = page.getByRole("button", { name: "调整选区左上角", exact: true });
  await corner.focus();
  await corner.press("ArrowRight");
  await corner.press("ArrowDown");
  await expect(page.getByTestId("crop-selection")).not.toHaveCSS("left", "0px");
  await page.getByRole("button", { name: "使用整张图", exact: true }).click();
  await expect(page.getByTestId("crop-selection")).toHaveCSS("left", "0px");
  await page.getByTestId("flow-current").getByRole("button", { name: "手动录入", exact: true }).click();
  await expect(page.getByLabel("识别结果")).toBeVisible();
});

test("replacing a photo does not reuse the previous question's selection", async ({ page }) => {
  await openSyntheticPhoto(page);
  const selection = page.getByTestId("crop-selection");
  await page.getByRole("button", { name: "调整选区左上角" }).press("ArrowRight");
  await expect(selection).not.toHaveCSS("left", "0px");
  const second = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 480;
    canvas.height = 640;
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.getByTestId("gallery-input").setInputFiles({
    name: "portrait.png", mimeType: "image/png", buffer: Buffer.from(second, "base64"),
  });
  await expect(page.getByAltText("待识别题目")).toHaveJSProperty("naturalWidth", 480);
  await expect(selection).toHaveCSS("left", "0px");
  await page.getByRole("button", { name: "开始识别", exact: true }).click();
  await expect(page.getByLabel("识别结果")).toHaveValue("已识别选中的题目");
  expect(await page.evaluate(() => (window as any).__cropInput)).toMatchObject({ width: 480, height: 640 });
});
