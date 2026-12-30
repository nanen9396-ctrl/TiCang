import { useEffect, useRef, useState } from "react";
import { KeyboardInput, useKeyboard } from "./mobile";
import { activateSolveTrial, type SolveSite } from "./solve-client";

export function SolveActivation({ site, onActivated }: {
  site: SolveSite;
  onActivated: (site: SolveSite) => void;
}) {
  const keyboard = useKeyboard();
  const [code, setCode] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);

  const activate = async () => {
    if (pending.current) return;
    keyboard.hide();
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus("");
    setCode("");
    try {
      const enabled = await activateSolveTrial(site, code, controller.signal);
      if (!controller.signal.aborted) onActivated(enabled);
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error instanceof TypeError
        ? "无法连接试用服务，请联网后重试"
        : error instanceof Error ? error.message : "试用激活失败，请重试");
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  };

  return <section>
    <label className="text-field">
      <span>云解题试用激活码</span>
      <KeyboardInput type="password" value={code} autoComplete="off" spellCheck={false}
        autoCapitalize="none" maxLength={80} disabled={busy}
        onChange={event => setCode(event.target.value)} onBlur={() => keyboard.hide()} />
    </label>
    <button className="choice-chip" type="button" disabled={busy || !code.trim()}
      onClick={() => void activate()}>{busy ? "正在激活…" : "激活云解题试用"}</button>
    {status && <p role="status">{status}</p>}
  </section>;
}
