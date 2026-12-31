import type { StoredQuestion } from "./wrongbook-model";

export const pendingAnswer = "答案待生成";

// Only trust a dedicated correction line in the unedited image transcription.
export function checkCorrection(question: StoredQuestion): StoredQuestion {
  if (question.answer || !question.image.size) return question;
  const candidates = question.ocr?.split(/\r?\n/).flatMap(line => {
    const colon = line.search(/[:：]/);
    if (colon < 0) return [];
    const label = line.slice(0, colon).replace(/\s/g, "");
    if (!/^(?:老师订正|教师订正|订正答案|已改正答案|更正答案)$/.test(label)) return [];
    const value = line.slice(colon + 1).trim();
    const compact = value.replace(/\s/g, "");
    if (!compact || compact.length > 100 || /[?？]|待定|未知|无法确定/.test(compact)) return [];
    return [value];
  });
  const answer = candidates?.length === 1 ? candidates[0] : "";
  return {
    ...question, answer, answerAt: new Date().toISOString(),
    source: answer ? "原图已改正答案" : pendingAnswer,
  };
}
