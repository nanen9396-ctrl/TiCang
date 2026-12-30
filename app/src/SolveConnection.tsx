import { useEffect, useRef, useState } from "react";
import { SolveActivation } from "./SolveActivation";
import { getSolveSite, type SolveConnection } from "./solve-client";

export function useSolveConnection(active: boolean, refreshWhenConnected = false) {
  const [result, setResult] = useState<SolveConnection | null>(null);
  const [loading, setLoading] = useState("正在连接云解题…");
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);
  const retry = () => setAttempt(value => value + 1);
  const cancel = () => {
    pending.current?.abort();
    setResult("已取消连接");
  };

  useEffect(() => {
    setResult(null);
    if (!active) return;
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    setLoading("正在连接云解题…");
    void getSolveSite(signal, () => setLoading("正在重试连接（1/1）…")).then(value => {
      if (!signal.aborted) setResult(value);
    }).catch(() => {
      if (!signal.aborted) setResult("无法读取云解题状态");
    });
    return () => controller.abort();
  }, [active, attempt]);

  const site = typeof result === "object" ? result : null;
  const panel = !result || typeof result === "string" ? <>
    <p role="status">{result ?? loading}</p>
    {result === null
      ? <button type="button" className="choice-chip" onClick={cancel}>取消连接</button>
      : <button type="button" className="choice-chip" onClick={retry}>重试连接</button>}
  </> : <>
    <p role="status">云解题已连接{result.trial && (result.trial.activated ? " · 试用已激活" : " · 试用未激活")}</p>
    {result.trial && !result.trial.activated
      ? <SolveActivation site={result} onActivated={setResult} />
      : refreshWhenConnected && <button type="button" className="choice-chip" onClick={retry}>刷新连接状态</button>}
  </>;
  return { site, panel, setSite: setResult };
}

export function SolveSettings() {
  const connection = useSolveConnection(true, true);
  return <section className="panel">
    {connection.panel}
    <p className="p-sub">本机录题和复习无需激活。云解题需在错题详情中逐题确认。</p>
  </section>;
}
