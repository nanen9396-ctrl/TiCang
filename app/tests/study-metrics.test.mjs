import assert from "node:assert/strict";
import test from "node:test";

let model;
try {
  model = await import("../src/study-metrics.ts");
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
}

const local = (day, hour = 12) => new Date(2026, 10, day, hour);
const question = (id, day = 1) => ({ id, createdAt: local(day).toISOString() });

test("keeps today's total stable on grading and excludes duplicate same-day grades", () => {
  const now = local(4);
  const first = question("first");
  const second = question("second");
  const graded = model?.reviewQuestion(first, true, now);
  assert.ok(graded, "grades should be persisted on the question");
  assert.equal(model.reviewQuestion(graded, false, local(4, 17)), graded);
  assert.deepEqual(graded.reviews, [{ at: now.toISOString(), mastered: true }]);
  const { todayDone, todayTotal, due, chart } = model.studyMetrics([graded, second], now);
  assert.equal(todayDone, 1);
  assert.equal(todayTotal, 2);
  assert.deepEqual(due.map(({ id }) => id), ["second"]);
  assert.deepEqual(chart.at(-1), { label: "今天", count: 1, today: true });
});

test("reschedules missed questions for tomorrow and graduates after three consecutive mastered grades", () => {
  const start = model?.reviewQuestion(question("one"), false, local(4));
  assert.ok(start, "review schedule should exist");
  assert.equal(model.wrongCount(start, local(4)), 1);
  assert.equal(model.isDue(start, local(4, 18)), false);
  assert.equal(model.isDue(start, local(5)), true);
  const first = model.reviewQuestion(start, true, local(5));
  assert.equal(model.isDue(first, local(6)), false);
  assert.equal(model.isDue(first, local(7)), true);
  const second = model.reviewQuestion(first, true, local(7));
  assert.equal(model.isDue(second, local(10)), false);
  const third = model.reviewQuestion(second, true, local(11));
  assert.equal(model.questionMastered(third, local(12)), true);
  assert.equal(model.isDue(third, local(12)), false);
  assert.equal(model.masteryOf([third, question("other")], local(12)), 50);
});

test("builds the chart and weekly counts from actual timestamps", () => {
  const now = local(4);
  assert.equal(model?.dayKey(now), "2026-11-04");
  const past = model.reviewQuestion(question("older"), false, local(2));
  const recent = model.reviewQuestion(question("recent", 3), true, local(3));
  const today = model.reviewQuestion(question("today", 4), false, now);
  const metrics = model.studyMetrics([past, recent, today], now);
  assert.equal(metrics.weekAdded, 2);
  assert.equal(metrics.streak, 3);
  assert.deepEqual(metrics.chart.map(({ count }) => count), [0, 0, 0, 0, 1, 1, 1]);
  assert.equal(metrics.tomorrow, 2);
  assert.equal(metrics.weekDue, 2);
  assert.equal(metrics.masteryDelta, 0);
  assert.equal(model.studyMetrics([], now).masteryDelta, null);
  assert.equal(model.formatStudyDate(local(4).toISOString(), now), "今天 12:00");
  assert.equal(model.formatStudyDate(local(3).toISOString(), now), "昨天 12:00");
});

test("reschedules at the next local midnight across a clock change", () => {
  const started = model.reviewQuestion(question("one", 0), false, local(0, 23));
  assert.equal(model.isDue(started, new Date(2026, 9, 31, 23, 59, 59)), false);
  assert.equal(model.isDue(started, local(1, 0)), true);
});

test("keeps future review history out of current statistics after a clock rollback", () => {
  const now = local(4);
  const future = {
    ...question("future"),
    reviews: [
      { at: local(5).toISOString(), mastered: false },
      { at: local(6).toISOString(), mastered: false },
      { at: local(7).toISOString(), mastered: false },
      { at: local(8).toISOString(), mastered: true },
      { at: local(9).toISOString(), mastered: true },
      { at: local(10).toISOString(), mastered: true },
    ],
  };

  assert.equal(model.questionStatus(future, now), "weak");
  assert.equal(model.questionStatus(future, local(7)), "weak");
  assert.equal(model.questionStatus(future, local(8)), "mid");
  assert.equal(model.questionStatus(future, local(9)), "mid");
  assert.equal(model.questionStatus(future, local(10)), "good");
  assert.equal(model.questionMastered(future, now), false);
  assert.equal(model.masteryOf([future], now), 0);
  assert.equal(model.wrongCount(future, now), 0);
  const metrics = model.studyMetrics([future], now);
  assert.equal(metrics.mastery, 0);
  assert.equal(metrics.mastered, 0);
  assert.deepEqual(metrics.weak, []);
  assert.deepEqual(metrics.chart.map(({ count }) => count), [0, 0, 0, 0, 0, 0, 0]);

  // A non-graduated future tail still defers review, so grading cannot append an earlier event.
  const futurePending = {
    ...question("future-pending"),
    reviews: [{ at: local(5).toISOString(), mastered: false }],
  };
  assert.equal(model.isDue(futurePending, now), false);
  assert.equal(model.reviewQuestion(futurePending, false, now), futurePending);
});
