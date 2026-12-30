import { checkCancelled, solveDeadline } from "./solve-abort";
import { Capacitor, registerPlugin } from "@capacitor/core";
import { humanToken } from "./turnstile";

export type SolveSite = { origin: string; siteKey: string; trial?: { activated: boolean } };
const androidCheck = registerPlugin<{
  exchange(input: Exchange & { id: string }): Promise<{ status: number; type: string; body: string }>;
  exchange(input: { op: "diagnose"; id: string }): Promise<{ summary: string; returnedAt: number }>;
  abortExchange(input: { id: string }): Promise<void>;
  configuration(): Promise<{ origin: string }>;
  verify(input: { binding: string }): Promise<{ challenge: string }>;
  cancel(input: { binding: string }): Promise<void>;
}>("SolveCheck");

const hex = (data: Uint8Array) => Array.from(data, n => n.toString(16).padStart(2, "0")).join("");
const randomSecret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const secret = /^[0-9a-f]{64}$/;
const localTrialKey = (origin: string) => "ticang.solve-trial:" + origin;

function trialHeaders(origin: string): Record<string, string> {
  const value = localStorage.getItem(localTrialKey(origin));
  return value && secret.test(value) ? { "X-Ticang-Trial": value } : {};
}

async function authorize(site: SolveSite, host: HTMLElement, text: string, image: string | undefined, signal: AbortSignal) {
  if (!site.origin) return { challenge: await humanToken(host, site.siteKey, signal) };
  // Only the salted commitment goes to the isolated verification WebView.
  const verifier = randomSecret();
  const data = new TextEncoder().encode(JSON.stringify([verifier, text, image]));
  const binding = hex(new Uint8Array(await crypto.subtle.digest("SHA-256", data)));
  checkCancelled(signal);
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

type Exchange = {
  op: "status" | "activate" | "ticket" | "solve";
  payload?: Record<string, string | undefined>;
  trial?: string;
  ticket?: string;
  verifier?: string;
};

const networkHint = "请在系统设置 → 应用 → 题仓 → 流量使用中检查 WLAN 和移动数据权限";
const failures: Record<string, string> = {
  DNS: "域名解析失败（DNS）",
  TLS: "安全连接失败（TLS），请检查系统时间和证书",
  CONNECT: "联网失败",
  TIMEOUT: "云解题连接超时（原生网络）",
  JS_DEADLINE: "云解题连接超时（JS 等待原生返回）",
  REDIRECT: "云解题响应错误（拒绝重定向）",
  RESPONSE: "云解题响应格式错误",
  INVALID: "云解题请求未获授权，请重新检查连接",
};

class NativeFailure extends Error {
  constructor(readonly category: string) {
    super(failures[category] ?? "原生联网服务不可用");
  }
}

async function exchange(origin: string, signal: AbortSignal, request: Exchange): Promise<Response> {
  checkCancelled(signal);
  if (!origin) {
    const { op, ticket, payload } = request;
    const path = op === "solve" ? route : route + "/" + op;
    return fetch(path, {
      method: payload ? "POST" : "GET", signal, cache: "no-store",
      redirect: "error", credentials: "omit", referrerPolicy: "no-referrer",
      headers: {
        ...(payload && { "Content-Type": "application/json" }),
        ...(ticket && { Authorization: "Bearer " + ticket }),
      },
      body: JSON.stringify(payload),
    });
  }
  const result = await nativeRequest(signal, id => androidCheck.exchange({ id, ...request }));
  return new Response(result.body, { status: result.status, headers: { "Content-Type": result.type } });
}

async function nativeRequest<T>(signal: AbortSignal, send: (id: string) => Promise<T>): Promise<T> {
  checkCancelled(signal);
  const id = randomSecret();
  let rejectAbort: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    rejectAbort = () => reject(new DOMException("Cancelled", "AbortError"));
  });
  const abort = () => {
    rejectAbort();
    void androidCheck.abortExchange({ id }).catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  try {
    const result = await Promise.race([send(id), cancelled]);
    checkCancelled(signal);
    return result;
  } catch (error) {
    checkCancelled(signal);
    throw new NativeFailure(error instanceof Error ? error.message : "CONNECT");
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

// Leave room for the 26 s native watchdog to report the failed stage over the bridge.
const androidStatusDeadline = 31_000;

export async function diagnoseStatus(cancel: AbortSignal) {
  const start = performance.now();
  const deadline = solveDeadline(cancel, androidStatusDeadline);
  const prefix = "TiCang-v5 GET status ms";
  try {
    const { summary, returnedAt } = await nativeRequest(deadline.signal,
      id => androidCheck.exchange({ id, op: "diagnose" }));
    const bridge = Date.now() - returnedAt;
    const total = Math.round(performance.now() - start);
    const delay = bridge >= 0 && bridge <= total + 5 ? bridge : "?";
    return prefix + " " + summary + " Java→JS≈" + delay + " total=" + total;
  } catch (error) {
    checkCancelled(cancel);
    const result = deadline.signal.aborted ? "JS_DEADLINE" :
      error instanceof NativeFailure && error.category === "INVALID" ? "UNAVAILABLE" : "BRIDGE_ERROR";
    return prefix + " result=" + result + " Java→JS=? total=" + Math.round(performance.now() - start);
  } finally {
    deadline.dispose();
  }
}

export type SolveConnection = SolveSite | string;

async function readStatus(origin: string, signal: AbortSignal): Promise<SolveConnection> {
  const headers = origin ? trialHeaders(origin) : {};
  const response = await exchange(origin, signal, { op: "status", trial: headers["X-Ticang-Trial"] });
  const invalid = "云解题响应格式错误";
  if (![200, 503].includes(response.status)) return "云解题响应错误（HTTP " + response.status + "）";
  if (!response.headers.get("Content-Type")?.includes("application/json")) return invalid;
  const data = await response.json();
  if (data?.enabled === false) return "云解题服务已关闭或额度不可用";
  if (!response.ok || data?.enabled !== true || typeof data.siteKey !== "string" ||
      !/^[a-zA-Z0-9_-]{1,128}$/.test(data.siteKey)) return invalid;
  if (data.mode === "trial") {
    if (!origin || typeof data.activated !== "boolean" || (data.activated && !headers["X-Ticang-Trial"])) return invalid;
    return { origin, siteKey: data.siteKey, trial: { activated: data.activated } };
  }
  if (data.mode !== undefined) return invalid;
  return { origin, siteKey: data.siteKey };
}

export async function getSolveSite(cancel: AbortSignal, onRetry: () => void): Promise<SolveConnection> {
  let origin = "";
  if (Capacitor.isNativePlatform()) {
    if (Capacitor.getPlatform() !== "android") return "此平台未配置云解题";
    try {
      origin = (await androidCheck.configuration()).origin;
      if (!origin) return "此安装包未配置云解题";
      if (!origin.startsWith("https://") || new URL(origin).origin !== origin) return "云解题地址配置错误";
    } catch {
      return "无法读取云解题配置";
    }
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    const deadline = solveDeadline(cancel, origin ? androidStatusDeadline : 12_000);
    try {
      return await readStatus(origin, deadline.signal);
    } catch (error) {
      checkCancelled(cancel);
      if (origin && (error instanceof NativeFailure || deadline.signal.aborted)) {
        const failure = error instanceof NativeFailure ? error : new NativeFailure("JS_DEADLINE");
        if (!["DNS", "CONNECT", "TIMEOUT", "JS_DEADLINE"].includes(failure.category)) return failure.message;
        if (attempt === 1) return failure.message + "。" + networkHint;
        onRetry();
        continue;
      }
      if (error instanceof SyntaxError) return "云解题响应格式错误";
      if (!deadline.signal.aborted && !(error instanceof TypeError)) return "无法读取云解题状态";
      if (!navigator.onLine) return "当前离线，无法连接云解题";
      if (attempt === 1) return deadline.signal.aborted ? "云解题连接超时" : "联网失败，请检查网络或服务访问权限";
      onRetry();
    } finally {
      deadline.dispose();
    }
  }
  return "联网失败";
}

export async function activateSolveTrial(site: SolveSite, code: string, signal: AbortSignal): Promise<SolveSite> {
  const invitation = code.trim().toLowerCase();
  if (!site.origin || !site.trial || !secret.test(invitation)) throw new Error("请输入完整的 64 位试用激活码");
  const storageKey = localTrialKey(site.origin);
  const seedKey = storageKey + ":seed";
  let seed = localStorage.getItem(seedKey);
  if (!seed || !secret.test(seed)) {
    seed = randomSecret();
    localStorage.setItem(seedKey, seed);
  }
  // Derive a distinct client credential for each invitation. Retrying the
  // same invitation after a lost reply recovers the same credential.
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(seed), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const client = hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(invitation))));
  const deadline = solveDeadline(signal, 16_000);
  try {
    const response = await exchange(site.origin, deadline.signal, {
      op: "activate", payload: { code: invitation, client },
    });
    if (response.status === 403) throw new Error("试用码无效、已过期、已撤销或已在其他设备使用");
    assertResponse(response);
    if ((await response.json())?.activated !== true) throw new Error("试用激活未完成，请重试");
    checkCancelled(deadline.signal);
  } catch (error) {
    if (!signal.aborted && deadline.signal.aborted) throw new Error("激活请求超时，请重试");
    throw error;
  } finally {
    deadline.dispose();
  }
  localStorage.setItem(storageKey, client);
  return { ...site, trial: { activated: true } };
}

export class SolveTrialInactive extends Error {}

async function assertSolveResponse(response: Response, trial: boolean) {
  if (trial && response.status === 403 && response.headers.get("Content-Type")?.includes("application/json")) {
    if ((await response.json().catch(() => null))?.error === "trial") {
      throw new SolveTrialInactive("试用已失效，请输入新的激活码");
    }
  }
  assertResponse(response);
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
  if (!site.origin && !navigator.onLine) throw new Error("当前离线，请联网后重试");
  const trial = site.trial ? trialHeaders(site.origin) : {};
  if (site.trial && (!site.trial.activated || !trial["X-Ticang-Trial"])) {
    throw new SolveTrialInactive("请先激活云解题试用");
  }
  const { challenge, binding, verifier } = await authorize(site, host, text, image, cancel);
  checkCancelled(cancel);
  onVerified();
  const deadline = solveDeadline(cancel, 28_000);
  try {
    const { signal } = deadline;
    const issued = await exchange(site.origin, signal, {
      op: "ticket", trial: trial["X-Ticang-Trial"], payload: { challenge, binding },
    });
    await assertSolveResponse(issued, Boolean(site.trial));
    const { ticket } = await issued.json();
    if (typeof ticket !== "string" || !/^[a-f0-9]{64}$/.test(ticket)) throw new Error("匿名凭证无效，请重试");
    const response = await exchange(site.origin, signal, {
      op: "solve", trial: trial["X-Ticang-Trial"], ticket, verifier, payload: { prompt: text, image },
    });
    await assertSolveResponse(response, Boolean(site.trial));
    const result = await response.json().catch(() => {
      checkCancelled(signal);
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
    if (deadline.signal.aborted) throw new Error("解题请求超时，请重试");
    if (error instanceof TypeError) throw new Error("无法连接解题服务，请联网后重试");
    throw error;
  } finally {
    deadline.dispose();
  }
}
