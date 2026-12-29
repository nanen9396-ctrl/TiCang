// @ts-expect-error Node's native TypeScript runner needs the explicit source extension.
import { questionTypes, type QuestionType, type StoredQuestion, type StudyReview } from "./wrongbook-model.ts";

export const MAX_BACKUP_BYTES = 100 * 1024 * 1024;

type BackupQuestion = Omit<StoredQuestion, "image"> & {
  image: { type: string; base64: string } | null;
};

type BackupDocument = {
  format: "ticang";
  version: 1;
  exportedAt: string;
  questions: BackupQuestion[];
};

const acceptedBackupFormats = new Set(["ticang", "cuotiji"]);
const invalidBase64Pattern = /[^A-Za-z0-9+/]/;

function fail(message: string): never {
  throw new Error(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString() === value;
}

async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function base64ToBlob(type: string, value: string): Blob {
  if (!type.startsWith("image/")) fail("备份中的图片类型无效");
  if (!value || value.length % 4 !== 0 || invalidBase64Pattern.test(value.replace(/={1,2}$/, ""))) {
    fail("备份中的图片数据无效");
  }
  let binary: string;
  try {
    binary = atob(value);
  } catch {
    fail("备份中的图片数据无效");
  }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new Blob([bytes], { type });
}

function parseQuestion(value: unknown): StoredQuestion {
  if (!isRecord(value) || (value.image !== null && !isRecord(value.image))) fail("备份中的题目数据无效");
  const { id, prompt, answer, target, subject, questionType, note, createdAt, updatedAt, reviews, image } = value;
  const strings = [id, prompt, answer, target, subject, note, createdAt];
  if (strings.some((field) => typeof field !== "string") || !(id as string).trim() || !(prompt as string).trim()) {
    fail("备份中的题目数据无效");
  }
  if (!questionTypes.includes(questionType as QuestionType) || !isIsoTimestamp(createdAt)) {
    fail("备份中的题目数据无效");
  }
  if (image && typeof image.type !== "string") fail("备份中的图片类型无效");
  if (image && typeof image.base64 !== "string") fail("备份中的图片数据无效");
  if (updatedAt !== undefined && (!isIsoTimestamp(updatedAt) || updatedAt < createdAt)) fail("备份中的更新时间无效");
  let history: StudyReview[] | undefined;
  if (reviews !== undefined) {
    if (!Array.isArray(reviews)) fail("备份中的复习记录无效");
    let previous = "";
    history = reviews.map((review: unknown) => {
      if (!isRecord(review) || !isIsoTimestamp(review.at) || review.at < createdAt || review.at <= previous || typeof review.mastered !== "boolean") {
        fail("备份中的复习记录无效");
      }
      previous = review.at;
      return { at: review.at, mastered: review.mastered };
    });
  }
  const crop = value.crop;
  let selection: StoredQuestion["crop"];
  if (crop !== undefined) {
    if (!isRecord(crop)) fail("题目选区无效");
    const { left, top, right, bottom } = crop;
    if (typeof left !== "number" || typeof top !== "number" ||
        typeof right !== "number" || typeof bottom !== "number" ||
        !(0 <= left && left < right && right <= 1 && 0 <= top && top < bottom && bottom <= 1)) {
      fail("题目选区无效");
    }
    selection = { left, top, right, bottom };
  }
  const metadata: Record<string, string> = {};
  for (const key of ["ocr", "source", "answerAt", "verification", "points", "reason", "sample"]) {
    const field = value[key];
    if (field === undefined) continue;
    if (typeof field !== "string" || (key === "answerAt" && !isIsoTimestamp(field))) fail("题目附加信息无效");
    metadata[key] = field;
  }
  return {
    ...metadata,
    ...(selection && { crop: selection }),
    id: id as string,
    prompt: prompt as string,
    answer: answer as string,
    target: target as string,
    subject: subject as string,
    questionType: questionType as QuestionType,
    note: note as string,
    createdAt,
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(history !== undefined ? { reviews: history } : {}),
    image: image ? base64ToBlob(image.type as string, image.base64 as string) : new Blob(),
  };
}

export async function createBackupBlob(
  questions: readonly StoredQuestion[],
  exportedAt = new Date(),
): Promise<Blob> {
  const estimatedBase64Bytes = questions.reduce((total, question) => total + 4 * Math.ceil(question.image.size / 3), 0);
  if (estimatedBase64Bytes > MAX_BACKUP_BYTES) fail("备份文件不能超过 100 MB");
  const encodedQuestions: BackupQuestion[] = [];
  for (const question of questions) {
    encodedQuestions.push({
      ...question,
      image: question.image.size === 0 && question.image.type === ""
        ? null
        : { type: question.image.type, base64: await blobToBase64(question.image) },
    });
  }
  const document: BackupDocument = {
    format: "ticang",
    version: 1,
    exportedAt: exportedAt.toISOString(),
    questions: encodedQuestions,
  };
  const blob = new Blob([JSON.stringify(document)], { type: "application/json" });
  if (blob.size > MAX_BACKUP_BYTES) fail("备份文件不能超过 100 MB");
  return blob;
}

export async function parseBackupFile(file: Pick<Blob, "size" | "text">): Promise<StoredQuestion[]> {
  if (file.size > MAX_BACKUP_BYTES) fail("备份文件不能超过 100 MB");
  let value: unknown;
  try {
    value = JSON.parse(await file.text());
  } catch {
    fail("备份文件不是有效的 JSON");
  }
  if (!isRecord(value) || !acceptedBackupFormats.has(value.format as string)) fail("不是题仓备份文件");
  if (value.version !== 1) fail("不支持的备份版本");
  if (!isIsoTimestamp(value.exportedAt) || !Array.isArray(value.questions)) {
    fail("备份文件结构无效");
  }
  return value.questions.map(parseQuestion);
}
