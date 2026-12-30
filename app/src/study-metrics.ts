import type { StoredQuestion, StudyReview } from "./wrongbook-model";

const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
const pad = (value: number) => String(value).padStart(2, "0");

export const dayKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

export function calendarDay(date: Date, offset = 0): Date {
  const day = new Date(date);
  day.setDate(day.getDate() + offset);
  day.setHours(0, 0, 0, 0);
  return day;
}

function masteryRun(reviews: readonly StudyReview[]): number {
  let count = 0;
  for (let index = reviews.length - 1; index >= 0 && count < 3 && reviews[index].mastered; index -= 1) {
    count += 1;
  }
  return count;
}

function reviewsThrough(question: StoredQuestion, now: Date): readonly StudyReview[] {
  const cutoff = now.getTime();
  return (question.reviews ?? []).filter(({ at }) => Date.parse(at) <= cutoff);
}

export function questionStatus(question: StoredQuestion, now: Date): "weak" | "mid" | "good" {
  const run = masteryRun(reviewsThrough(question, now));
  return run === 3 ? "good" : run > 0 ? "mid" : "weak";
}

export function questionMastered(question: StoredQuestion, now: Date): boolean {
  return questionStatus(question, now) === "good";
}

export function masteryOf(questions: readonly StoredQuestion[], now: Date): number {
  return questions.length ? Math.round(100 * questions.filter((question) => questionMastered(question, now)).length / questions.length) : 0;
}

export function wrongCount(question: StoredQuestion, now: Date): number {
  return reviewsThrough(question, now).filter(({ mastered }) => !mastered).length;
}

export function nextReviewDay(question: StoredQuestion): Date | null {
  const reviews = question.reviews ?? [];
  const last = reviews[reviews.length - 1];
  if (!last) return calendarDay(new Date(question.createdAt));
  const mastered = masteryRun(reviews);
  // ponytail: a local 1/2/4-day interval is enough until a scheduling algorithm exists.
  return mastered === 3 ? null : calendarDay(new Date(last.at), 2 ** mastered);
}

export function isDue(question: StoredQuestion, now: Date): boolean {
  const next = nextReviewDay(question);
  return next !== null && next <= now && Date.parse(question.createdAt) <= now.getTime();
}

export function reviewQuestion(question: StoredQuestion, mastered: boolean, now: Date): StoredQuestion {
  if (!isDue(question, now)) return question;
  return { ...question, reviews: [...(question.reviews ?? []), { at: now.toISOString(), mastered }] };
}

export function studyMetrics(questions: readonly StoredQuestion[], now: Date) {
  const startOfWeek = calendarDay(now, -((now.getDay() + 6) % 7));
  const endOfWeek = calendarDay(startOfWeek, 7);
  const startOfTomorrow = calendarDay(now, 1);
  const endOfTomorrow = calendarDay(now, 2);
  const byDay = new Map<string, number>();
  const today = dayKey(now);
  const due: StoredQuestion[] = [];
  const weak: StoredQuestion[] = [];
  let mastered = 0;
  let tomorrow = 0;
  let weekDue = 0;
  let weekAdded = 0;
  let previousTotal = 0;
  let previousMastered = 0;
  let todaySelfMastered = 0;

  for (const question of questions) {
    const created = new Date(question.createdAt);
    if (created > now) continue;
    const reviews = question.reviews ?? [];
    if (created >= startOfWeek) weekAdded += 1;
    else {
      previousTotal += 1;
      if (masteryRun(reviews.filter(({ at }) => Date.parse(at) < startOfWeek.getTime())) === 3) previousMastered += 1;
    }
    if (questionMastered(question, now)) mastered += 1;
    if (wrongCount(question, now) >= 3) weak.push(question);
    const next = nextReviewDay(question);
    if (next !== null) {
      if (next <= now) due.push(question);
      if (next >= startOfTomorrow && next < endOfTomorrow) tomorrow += 1;
      if (next >= startOfTomorrow && next < endOfWeek) weekDue += 1;
    }
    // Time-zone changes can put multiple historical events on the same local day.
    const dates = new Map(reviews.filter(({ at }) => Date.parse(at) <= now.getTime())
      .map(({ at, mastered }) => [dayKey(new Date(at)), mastered] as const));
    if (dates.get(today)) todaySelfMastered += 1;
    for (const day of dates.keys()) byDay.set(day, (byDay.get(day) ?? 0) + 1);
  }

  const todayDone = byDay.get(today) ?? 0;
  const mastery = masteryOf(questions, now);
  let streak = 0;
  for (let offset = todayDone ? 0 : -1; byDay.has(dayKey(calendarDay(now, offset))); offset -= 1) streak += 1;
  const chart = Array.from({ length: 7 }, (_, index) => {
    const day = calendarDay(now, index - 6);
    return { label: index === 6 ? "今天" : `周${weekdays[day.getDay()]}`, count: byDay.get(dayKey(day)) ?? 0, today: index === 6 };
  });
  return {
    todayDone, todaySelfMastered, todayTotal: todayDone + due.length, due, chart, streak, weekAdded, mastery,
    masteryDelta: previousTotal ? mastery - Math.round(100 * previousMastered / previousTotal) : null,
    tomorrow, weekDue, mastered, weak,
  };
}

export function formatStudyDate(iso: string | undefined, now: Date): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (!Number.isFinite(date.getTime())) return "";
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (dayKey(date) === dayKey(now)) return `今天 ${time}`;
  if (dayKey(date) === dayKey(calendarDay(now, -1))) return `昨天 ${time}`;
  if (date >= calendarDay(now, -6) && date <= now) return `周${weekdays[date.getDay()]}`;
  return `${date.getMonth() + 1}月${date.getDate()}日`;
}

// Early practice cannot accelerate graduation. A miss always schedules tomorrow.
export function gradePractice(q: StoredQuestion, mastered: boolean, now: Date) {
  if (mastered || isDue(q, now)) return reviewQuestion(q, mastered, now);
  if (Date.parse(q.reviews?.[q.reviews.length - 1]?.at ?? q.createdAt) >= now.getTime()) return q;
  return { ...q, reviews: [...(q.reviews ?? []), { at: now.toISOString(), mastered }] };
}

export function planGroups(questions: StoredQuestion[], now: Date) {
  const tomorrow = calendarDay(now, 1);
  const week = questions.filter(q => {
    const date = nextReviewDay(q);
    return date && date >= tomorrow && date < calendarDay(now, 8);
  });
  return [
    { label: "明天到期", items: week.filter(q => nextReviewDay(q)?.getTime() === tomorrow.getTime()) },
    { label: "未来7天内到期（含明天）", items: week },
    { label: "已掌握", items: questions.filter(q => questionMastered(q, now)) },
  ];
}
