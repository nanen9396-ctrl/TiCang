import { Capacitor, registerPlugin } from "@capacitor/core";
import { humanToken } from "./turnstile";

export type SolveSite = { origin: string; siteKey: string };
const androidCheck = registerPlugin<{
  configuration(): Promise<{ origin: string }>;
  verify(input: { binding: string }): Promise<{ challenge: string }>;
  cancel(input: { binding: string }): Promise<void>;
}>("SolveCheck");

const hex = (data: Uint8Array) => Array.from(data, n => n.toString(16).padStart(2, "0")).join("");

async function authorize(site: SolveSite, host: HTMLElement, text: string, image: string | undefined, signal: AbortSignal) {
  if (!site.origin) return { challenge: await humanToken(host, site.siteKey, signal) };
  // Only the salted commitment goes to the isolated verification WebView.
  const verifier = hex(crypto.getRandomValues(new Uint8Array(32)));
  const data = new TextEncoder().encode(JSON.stringify([verifier, text, image]));
  const binding = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
  signal.throwIfAborted();
  const abort = () => { void androidCheck.cancel({ binding }).catch(() => {}); };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const { challenge } = await androidCheck.verify({ binding });
    return { challenge, binding, verifier };
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export type Solution = { status: "solved"; answer: string; points: string } | { status: "uncertain" };

const route = "/api/solve";

export async function getSolveSite(signal: AbortSignal): Promise<SolveSite | null> {
  try {
    let origin = "";
    if (Capacitor.isNativePlatform()) {
      if (Capacitor.getPlatform() !== "android") return null;
      origin = (await androidCheck.configuration()).origin;
      if (!origin || !origin.startsWith("https://") || new URL(origin).origin !== origin) return null;
    }
    const response = await fetch(origin + route + "/status", {
      signal: AbortSignal.any([signal, AbortSignal.timeout(4000)]),
      cache: "no-store", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
    });
    if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) return null;
    const data = await response.json();
    return data?.enabled === true && typeof data.siteKey === "string" &&
      /^[a-zA-Z0-9_-]{1,128}$/.test(data.siteKey) ? { origin, siteKey: data.siteKey } : null;
  } catch { return null; }
}

function assertResponse(response: Response) {
  if (response.status === 403) throw new Error("人机校验或匿名凭证未通过，请重试");
  if ([404, 405, 501, 503].includes(response.status)) throw new Error("解题服务未接入或暂不可用，请稍后重试");
  if (response.status === 429) throw new Error("访客次数或全站额度已达上限，请稍后重试");
  if (response.status === 504) throw new Error("解题请求超时，请重试");
  if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
    throw new Error("解题服务返回失败，请重试");
  }
}

export async function solveQuestion(
  site: SolveSite, host: HTMLElement, prompt: string,
  cancel: AbortSignal, onVerified: () => void, image?: string,
): Promise<Solution> {
  const text = prompt.trim();
  if (!text || text.length > 4000) throw new Error("请提供 1–4000 字的可核对题干");
  if (!navigator.onLine) throw new Error("当前离线，请联网后重试");
  const { challenge, binding, verifier } = await authorize(site, host, text, image, cancel);
  cancel.throwIfAborted();
  onVerified();
  const timeout = AbortSignal.timeout(28_000);
  try {
    const signal = AbortSignal.any([cancel, timeout]);
    const issued = await fetch(site.origin + route + "/ticket", {
      method: "POST", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal, cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge, binding }),
    });
    assertResponse(issued);
    const { ticket } = await issued.json();
    if (typeof ticket !== "string" || !/^[a-f0-9]{64}$/.test(ticket)) throw new Error("匿名凭证无效，请重试");
    const response = await fetch(site.origin + route, {
      method: "POST", redirect: "error", credentials: "omit", referrerPolicy: "no-referrer", signal, cache: "no-store",
      headers: {
        "Content-Type": "application/json", Authorization: "Bearer " + ticket,
        ...(verifier && { "X-Ticang-Verifier": verifier }),
      },
      body: JSON.stringify({ prompt: text, image }),
    });
    assertResponse(response);
    const result = await response.json().catch(() => {
      signal.throwIfAborted();
      throw new Error("解题服务返回格式无效，请重试");
    });
    if (result?.status === "uncertain" && Object.keys(result).length === 1) return { status: "uncertain" };
    if (result?.status === "solved" && Object.keys(result).length === 3 &&
        typeof result.answer === "string" && result.answer.trim() && result.answer.length <= 800 &&
        typeof result.points === "string" && result.points.trim() && result.points.length <= 1000) {
      return { status: "solved", answer: result.answer.trim(), points: result.points.trim() };
    }
    throw new Error("解题结果无效，请重试");
  } catch (error) {
    if (cancel.aborted) throw error;
    if (timeout.aborted) throw new Error("解题请求超时，请重试");
    if (error instanceof TypeError) throw new Error("无法连接解题服务，请联网后重试");
    throw error;
  }
}
