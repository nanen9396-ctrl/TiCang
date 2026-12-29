export type Solution = { status: "solved"; answer: string; points: string } | { status: "uncertain" };

const route = "/api/solve";

export async function solveQuestion(prompt: string, cancel: AbortSignal, image?: string): Promise<Solution> {
  const text = prompt.trim();
  if (!text || text.length > 4000) throw new Error("请提供 1–4000 字的可核对题干");
  if (!navigator.onLine) throw new Error("当前离线，请联网后重试");
  const timeout = AbortSignal.timeout(28_000);
  try {
    const signal = AbortSignal.any([cancel, timeout]);
    const response = await fetch(route, {
      method: "POST", redirect: "error", signal, cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ prompt: text, image }),
    });
    if (response.status === 403) throw new Error("请登录获授权的私有预览后重试");
    if ([404, 405, 501, 503].includes(response.status)) throw new Error("解题服务未接入或暂不可用，请稍后重试");
    if (response.status === 429) throw new Error("解题受限或预算已用尽，请联系管理员核实额度");
    if (response.status === 504) throw new Error("解题请求超时，请重试");
    if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) {
      throw new Error("解题服务返回失败，请重试");
    }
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
