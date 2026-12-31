import type { StoredQuestion } from "./wrongbook-model";
import { calendarDay, dayKey, isDue, nextReviewDay, questionMastered } from "./study-metrics";

export const filters = ["今天到期", "没掌握", "答案待生成", "AI未核对", "原图已改正", "最近添加"];
export const reasons = ["概念不清", "计算失误", "审题漏条件", "公式记错", "粗心"];

export function tags(q: StoredQuestion, now: Date) {
  return [
    questionMastered(q, now) ? "毕业" : "待复习",
    isDue(q, now) && "今天到期",
    q.reviews?.[q.reviews.length - 1]?.mastered === false && "没掌握",
    !q.answer && "答案待生成",
    q.source === "AI 生成答案" && q.verification !== "已确认" && "AI未核对",
    q.source === "原图已改正答案" && "原图已改正",
    new Date(q.createdAt) >= calendarDay(now, -6) && "最近添加",
  ].filter(Boolean);
}

export function searchHit(q: StoredQuestion, query: string, now: Date, stem: boolean) {
  const fields = {
    题干: q.prompt, OCR: q.ocr,
    ...(!stem && {
      答案: q.answer, 要点: q.points, 题库: q.target, 科目: q.subject, 错因: q.reason,
      状态: tags(q, now).join(" "), 入库日期: dayKey(new Date(q.createdAt)), 笔记: q.note,
      题型: q.questionType, 试答: q.workingAnswer, LaTeX: q.latexNote, 来源: q.source, 核对: q.verification,
    }),
  };
  for (const [field, text] of Object.entries(fields)) {
    if (!text) continue;
    const pos = text.toLowerCase().indexOf(query.toLowerCase());
    if (pos >= 0) return {
      field, before: text.slice(Math.max(0, pos - 14), pos),
      match: text.slice(pos, pos + query.length), after: text.slice(pos + query.length, pos + query.length + 34),
    };
  }
}

export function dueFirst(items: StoredQuestion[]) {
  const date = (q: StoredQuestion) => nextReviewDay(q)?.getTime() ?? Infinity;
  return [...items].sort((a, b) => date(a) - date(b));
}

const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("zh", { granularity: "word" }) : null;
function keywords(text: string) {
  const words = segmenter ? Array.from(segmenter.segment(text), word => word.segment) : text.split(/\s+/);
  return words.filter(w => /^[\p{L}]{2,}$/u.test(w) && !["原图","校对","下列","以下","求解","请问","the"].includes(w));
}

export function relatedTo(base: StoredQuestion, items: StoredQuestion[]) {
  const words = new Set(keywords(base.prompt.toLowerCase()));
  return items.flatMap(q => {
    if (q.id === base.id) return [];
    const word = keywords(q.prompt.toLowerCase()).find(w => words.has(w));
    const why = [
      q.subject === base.subject && q.subject !== "待分类" && "同科目 · " + q.subject,
      word && "共享关键词 · " + word,
      q.reason && q.reason === base.reason && "同错因 · " + q.reason,
    ].filter(Boolean);
    return why.length ? [{ q, why: why.join(" / ") }] : [];
  });
}
