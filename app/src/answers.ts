import type { StoredQuestion } from "./wrongbook-model";

export const pendingAnswer = "答案待生成";

// Only trust a dedicated correction line in the unedited image transcription.
export function checkCorrection(question: StoredQuestion): StoredQuestion {
  if (question.answer || !question.image.size) return question;
  const candidates = question.ocr?.split(/\r?\n/).flatMap(line => {
    const match = /^(?:老师订正|教师订正|订正答案|已改正答案|更正答案)[:：](.{1,100})$/.exec(line.replace(/\s/g, ""));
    return match && !/[?？]|待定|未知|无法确定/.test(match[1]) ? [match[1]] : [];
  });
  const answer = candidates?.length === 1 ? candidates[0] : "";
  return {
    ...question, answer, answerAt: new Date().toISOString(),
    source: answer ? "原图已改正答案" : pendingAnswer,
  };
}
