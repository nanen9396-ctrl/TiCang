import { checkCancelled, solveDeadline } from "./solve-abort";
type Turnstile = {
  render: (container: HTMLElement, options: {
    sitekey: string;
    action: string;
    callback: (token: string) => void;
    "error-callback": () => void;
    "expired-callback": () => void;
    "timeout-callback": () => void;
  }) => string;
  remove: (id: string) => void;
};

const provider = window as Window & { turnstile?: Turnstile };
let loading: Promise<Turnstile> | undefined;

function loadTurnstile() {
  if (provider.turnstile) return Promise.resolve(provider.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    script.referrerPolicy = "no-referrer";
    const fail = () => {
      clearTimeout(timer);
      script.remove();
      reject(new Error("人机校验加载失败，仍可在本机使用题仓"));
    };
    const timer = setTimeout(fail, 8000);
    script.onerror = fail;
    script.onload = () => {
      if (!provider.turnstile) return fail();
      clearTimeout(timer);
      resolve(provider.turnstile);
    };
    document.head.append(script);
  }).catch(error => {
    loading = undefined;
    throw error;
  });
  return loading;
}

export async function humanToken(container: HTMLElement, siteKey: string, cancel: AbortSignal) {
  const turnstile = await loadTurnstile();
  checkCancelled(cancel);
  const deadline = solveDeadline(cancel, 120_000);
  const { signal } = deadline;
  let id: string | undefined;
  let abort: (() => void) | undefined;
  try {
    return await new Promise<string>((resolve, reject) => {
      abort = () => reject(cancel.aborted ? cancel.reason : new Error("人机校验超时，请重试"));
      signal.addEventListener("abort", abort, { once: true });
      const fail = () => { reject(new Error("人机校验未通过，请重试")); };
      id = turnstile.render(container, {
        sitekey: siteKey, action: "ticang_solve", callback: resolve,
        "error-callback": fail, "expired-callback": fail, "timeout-callback": fail,
      });
    });
  } finally {
    deadline.dispose();
    if (abort) signal.removeEventListener("abort", abort);
    if (id !== undefined) turnstile.remove(id);
  }
}
