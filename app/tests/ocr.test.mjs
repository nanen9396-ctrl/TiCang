import assert from "node:assert/strict";
import test from "node:test";

let recognizeQuestion, prepareQuestionOcr;
try {
  ({ recognizeQuestion, prepareQuestionOcr } = await import("../src/ocr.ts"));
} catch {
  // The red run proves the adapter does not exist yet.
}

test("returns trimmed OCR text and terminates its worker", async () => {
  let terminated = false;
  const text = await recognizeQuestion(
    new File(["image"], "question.png", { type: "image/png" }),
    () => {},
    async () => ({
      recognize: async () => ({ data: { text: "  题目内容\n" } }),
      terminate: async () => { terminated = true; },
    }),
  );

  assert.equal(text, "题目内容");
  assert.equal(terminated, true);
});

test("prewarms before selection is submitted and recognizes on that same worker once", async () => {
  assert.equal(typeof prepareQuestionOcr, "function");
  const image = new File(["crop"], "selection.png");
  let starts = 0;
  let stopped = 0;
  const session = prepareQuestionOcr(() => {}, async () => {
    starts += 1;
    return {
      recognize: async (file) => ({ data: { text: ` ${file.name} ` } }),
      terminate: async () => { stopped += 1; },
    };
  });
  assert.equal(starts, 1);
  assert.equal(await session.recognize(image), "selection.png");
  await assert.rejects(session.recognize(image), { name: "AbortError" });
  await session.dispose();
  assert.equal(stopped, 1);
});

test("cancels without waiting for initialization, then releases the late worker", async () => {
  assert.equal(typeof prepareQuestionOcr, "function");
  let stopped = 0;
  let seen = 0;
  const worker = Promise.withResolvers();
  const session = prepareQuestionOcr(() => {}, () => worker.promise);
  const abort = new AbortController();
  const result = session.recognize(new File(["crop"], "selection.png"), abort.signal);
  abort.abort();
  await assert.rejects(result, { name: "AbortError" });
  worker.resolve({
    recognize: async () => { seen += 1; return { data: { text: "late" } }; },
    terminate: async () => { stopped += 1; },
  });
  await session.dispose();
  assert.equal(seen, 0);
  assert.equal(stopped, 1);
});

test("keeps a prewarm failure available for recognition without an unhandled rejection", async () => {
  assert.equal(typeof prepareQuestionOcr, "function");
  const session = prepareQuestionOcr(() => {}, async () => { throw new Error("cannot load model"); });
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(session.recognize(new File(["crop"], "selection.png")), /cannot load model/);
  await session.dispose();
});

test("terminates its worker after recognition fails", async () => {
  let terminated = false;

  await assert.rejects(() => recognizeQuestion(
    new File(["image"], "question.png", { type: "image/png" }),
    () => {},
    async () => ({
      recognize: async () => { throw new Error("OCR failed"); },
      terminate: async () => { terminated = true; },
    }),
  ));

  assert.equal(terminated, true);
});

test("aborts in-flight recognition and terminates its worker", async () => {
  let terminated = 0;
  const controller = new AbortController();
  const recognition = recognizeQuestion(
    new File(["image"], "question.png", { type: "image/png" }),
    () => {},
    async () => ({
      recognize: async () => {
        await new Promise((resolve) => setTimeout(resolve, 30));
        return { data: { text: "迟到的题目" } };
      },
      terminate: async () => { terminated += 1; },
    }),
    controller.signal,
  );

  controller.abort();
  await assert.rejects(recognition, { name: "AbortError" });
  assert.equal(terminated, 1);
});

test("maps low-confidence symbols without highlighting gaps or guessing misaligned characters", async () => {
  const { describeOcr } = await import("../src/ocr-quality.ts");
  const line = (words) => ({ words, baseline: { x0: 0, x1: 100, y0: 0, y1: 5 } });
  const word = (...symbols) => ({ symbols: symbols.map(([text, confidence]) => ({ text, confidence })) });
  const blocks = [{ paragraphs: [{ lines: [line([word(["题", 65], ["仓", 99])]), line([word(["A", 90], ["B", 74])])] }] }];
  assert.deepEqual(describeOcr(blocks), { low: [{ start: 0, end: 1 }, { start: 4, end: 5 }], transcript: "题仓\nAB", tilt: 3 });
  blocks[0].paragraphs[0].lines[0].words[0].confidence = 40;
  assert.equal(describeOcr(blocks).low.length, 3);
});
