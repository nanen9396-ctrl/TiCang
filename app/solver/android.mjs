// This origin controls browser transport only. Siteverify, proof of possession,
// trusted edge identity and the shared D1 ledger authorize each request.
const localOrigin = "https://localhost";

export function androidCors(response) {
  response.headers.set("Access-Control-Allow-Origin", localOrigin);
  response.headers.set("Access-Control-Allow-Methods", "GET, POST");
  response.headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type, X-Ticang-Verifier, X-Ticang-Trial");
  response.headers.set("Vary", "Origin");
  return response;
}

export function isAndroid(request) {
  return request.headers.get("Origin") === localOrigin;
}

export function challengePage(siteKey, trial = false) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(siteKey)) return new Response(null, { status: 503 });
  const nonce = crypto.randomUUID();
  return new Response(`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>题仓人机校验</title><p id="progress">正在加载人机校验…</p><div id="check"></div>
<script nonce="${nonce}">
window.addEventListener("error", () => { if (window.TicangCheck) fail(); }, true);
function fail() { TicangCheck.postMessage("error"); }
function start() {
  if (!window.TicangCheck) return;
  TicangCheck.onmessage = function(event) {
    document.getElementById("progress").remove();
    turnstile.render("#check", {
      sitekey: "${siteKey}", action: "${trial ? "ticang_trial" : "ticang_android"}", cData: event.data, size: "compact",
      callback: token => TicangCheck.postMessage("token:" + token),
      "error-callback": fail, "timeout-callback": fail, "expired-callback": fail
    });
  };
  TicangCheck.postMessage("ready");
}
</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?onload=start&render=explicit"></script></html>`, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "Content-Security-Policy": `default-src 'none'; script-src 'nonce-${nonce}' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'`,
    },
  });
}
