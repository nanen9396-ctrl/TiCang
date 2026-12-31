import assert from "node:assert/strict";
import test from "node:test";

const crop = await import("../src/question-crop.ts").catch(() => ({}));

test("reverse drag crops outward to the actual photo pixels", () => {
  assert.equal(typeof crop.adjustCrop, "function");
  const region = crop.adjustCrop(null, { x: .8, y: .7 }, { x: .2, y: .25 }, "new");
  assert.deepEqual(crop.cropPixels(region, 1200, 800), { x: 240, y: 200, width: 720, height: 360 });
});

test("moving at the edge keeps size, and resize cannot invert the box", () => {
  assert.equal(typeof crop.adjustCrop, "function");
  const initial = { left: .2, top: .3, right: .6, bottom: .7 };
  const moved = crop.adjustCrop(initial, { x: .3, y: .5 }, { x: 1, y: 1 }, "move");
  assert.deepEqual(crop.cropPixels(moved, 100, 100), { x: 60, y: 60, width: 40, height: 40 });
  const resized = crop.adjustCrop(initial, { x: .2, y: .3 }, { x: .9, y: .9 }, "nw");
  assert.ok(resized.left < resized.right && resized.top < resized.bottom);
});

test("rotated camera photos fit WebKit while enlargement preserves a large unrotated crop", () => {
  const photo = { width: 4032, height: 3024 };
  const settings = { contrast: false, rotation: 0, enlarge: true };
  const original = crop.ocrGeometry(photo, settings);
  assert.equal(original.canvasWidth, photo.width);
  assert.equal(original.canvasHeight, photo.height);
  for (const rotation of [-15, 15]) {
    const rotated = crop.ocrGeometry(photo, { ...settings, rotation });
    assert.ok(rotated.canvasWidth * rotated.canvasHeight <= 16_777_216);
    assert.ok(rotated.canvasWidth > rotated.width && rotated.canvasHeight > rotated.height);
  }
});
