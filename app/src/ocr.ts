import { createWorker, OEM, type LoggerMessage, type Page, type OutputFormats } from "tesseract.js";

// @ts-expect-error Node's native TypeScript runner needs the explicit source extension.
import { describeOcr, type OcrDetails } from "./ocr-quality.ts";

export type OcrProgress = { status: string; progress: number };

export type OcrWorker = {
  recognize(image: File, options?: object, output?: Partial<OutputFormats>): Promise<{ data: { text: string; blocks?: Page["blocks"] } }>;
  terminate(): Promise<unknown>;
};

export type OcrWorkerFactory = (
  onProgress: (progress: OcrProgress) => void,
) => Promise<OcrWorker>;

const defaultFactory: OcrWorkerFactory = (onProgress) => createWorker(
  ["chi_sim", "eng"],
  OEM.LSTM_ONLY,
  {
    workerPath: "/ocr/v1/worker.min.js",
    corePath: "/ocr/v1/core",
    langPath: "/ocr/v1/lang",
    workerBlobURL: false,
    gzip: false,
    // ponytail: models ship with the app; avoid stale/duplicate IndexedDB model caches.
    cacheMethod: "none",
    // Initialization/recognition promises report errors to the scan screen.
    errorHandler: () => {},
    logger: (message: LoggerMessage) => onProgress({
      status: ({
        "loading tesseract core": "加载本地识别引擎",
        "initializing tesseract": "初始化识别引擎",
        "loading language traineddata": "加载本地中英文模型",
        "initializing api": "准备文字识别",
        "recognizing text": "正在识别文字",
      } as Record<string, string>)[message.status] ?? "正在准备识别",
      progress: message.progress,
    }),
  },
);

export function prepareQuestionOcr(
  onProgress: (progress: OcrProgress) => void,
  createWorkerFactory = defaultFactory,
): { recognize: (image: File, signal?: AbortSignal, onDetails?: (details: OcrDetails) => void) => Promise<string>; dispose: () => Promise<void> } {
  const lifecycle = new AbortController();
  const aborted = () => new DOMException("OCR aborted", "AbortError");
  let initialized = false;
  let consumed = false;
  let cleanup: Promise<void> | undefined;
  const worker = (async () => {
    const instance = await createWorkerFactory((progress) => {
      if (!lifecycle.signal.aborted) onProgress(progress);
    });
    initialized = true;
    return instance;
  })();
  // Warmup may fail before a caller begins recognition. Preserve the error for that caller.
  void worker.catch(() => {});

  const dispose = () => {
    lifecycle.abort();
    return cleanup ??= worker.then(async (instance) => { await instance.terminate(); }, () => {});
  };

  const recognize = async (image: File, signal?: AbortSignal, onDetails?: (details: OcrDetails) => void) => {
    if (consumed || lifecycle.signal.aborted) throw aborted();
    consumed = true;
    const cancel = () => lifecycle.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    let onAbort: (() => void) | undefined;

    try {
      if (signal?.aborted) cancel();
      if (lifecycle.signal.aborted) throw aborted();
      const stopped = new Promise<never>((_, reject) => {
        onAbort = () => reject(aborted());
        lifecycle.signal.addEventListener("abort", onAbort, { once: true });
      });
      const recognition = worker.then((instance) => {
        if (lifecycle.signal.aborted) throw aborted();
        return instance.recognize(image, {}, { text: true, blocks: !!onDetails });
      });
      const { data } = await Promise.race([recognition, stopped]);
      const text = data.text.trim();
      if (onDetails) onDetails(describeOcr(text, data.blocks ?? null));
      return text;
    } finally {
      signal?.removeEventListener("abort", cancel);
      if (onAbort) lifecycle.signal.removeEventListener("abort", onAbort);
      const finished = dispose().catch(() => {});
      // Tesseract exposes its worker only after initialization, so schedule late cleanup.
      if (initialized) await finished;
    }
  };

  return { recognize, dispose };
}

export async function recognizeQuestion(
  image: File,
  onProgress: (progress: OcrProgress) => void,
  createWorkerFactory = defaultFactory,
  signal?: AbortSignal,
  onDetails?: (details: OcrDetails) => void,
): Promise<string> {
  return prepareQuestionOcr(onProgress, createWorkerFactory).recognize(image, signal, onDetails);
}
