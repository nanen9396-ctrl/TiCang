import { useEffect, useRef, useState } from "react";
import { SolveActivation } from "./SolveActivation";
import { Capacitor } from "@capacitor/core";
import { diagnoseStatus, getSolveSite, type SolveConnection } from "./solve-client";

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
  return <>
    <section className="panel">
      {connection.panel}
      <p className="p-sub">本机录题和复习无需激活。云解题需在错题详情中逐题确认。</p>
    </section>
    {Capacitor.getPlatform() === "android" && <StatusDiagnostic />}
  </>;
}

function StatusDiagnostic() {
  const pending = useRef<AbortController | null>(null);
  const reportElement = useRef<HTMLParagraphElement>(null);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState("");
  const [feedback, setFeedback] = useState("");
  useEffect(() => () => pending.current?.abort(), []);

  const run = async () => {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setReport("");
    setFeedback("");
    try {
      setReport(await diagnoseStatus(controller.signal));
    } catch {
      setFeedback("诊断已取消");
    } finally {
      pending.current = null;
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      // Older Android WebViews can reject the async clipboard API.
      const selection = window.getSelection();
      const element = reportElement.current;
      let copied = false;
      if (selection && element) {
        const range = document.createRange();
        range.selectNodeContents(element);
        selection.removeAllRanges();
        selection.addRange(range);
        try {
          copied = document.execCommand("copy");
        } finally {
          selection.removeAllRanges();
        }
      }
      if (!copied) await navigator.clipboard.writeText(report);
      setFeedback("诊断报告已复制");
    } catch {
      setFeedback("请长按报告文字复制");
    }
  };

  return <details className="panel">
    <summary>连接诊断</summary>
    <p className="p-sub">仅查询一次服务状态，不发送试用凭证或题目。报告仅在本页显示，耗时单位为毫秒。</p>
    {busy ? <>
      <p role="status">正在诊断，最长等待 31 秒…</p>
      <button type="button" className="choice-chip" onClick={() => pending.current?.abort()}>取消诊断</button>
    </> : <button type="button" className="choice-chip" onClick={run}>运行连接诊断</button>}
    {report && <>
      <p ref={reportElement} className="solve-report">{report}</p>
      <button type="button" className="choice-chip" onClick={copy}>复制诊断报告</button>
    </>}
    {feedback && <p role="status">{feedback}</p>}
  </details>;
}
