import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";

const enabled = import.meta.env.PROD && !Capacitor.isNativePlatform() && "serviceWorker" in navigator;
type Status = "installing" | "ready" | "error";

export function useOfflineStatus() {
  const [status, setStatus] = useState<Status>("installing");
  const [size, setSize] = useState("");
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    const report = (value: Status) => {
      if (signal.aborted) return;
      if (value !== "installing") window.clearTimeout(timer);
      setStatus(value);
    };
    const timer = window.setTimeout(() => report("error"), 60_000);
    const watch = async () => {
      try {
        const registration = await navigator.serviceWorker.register("/offline.js");
        if (signal.aborted) return;
        if (registration.active) {
          report("ready");
          return;
        }
        const worker = registration.installing ?? registration.waiting;
        if (!worker) { report("error"); return; }
        const update = () => {
          if (worker.state === "activated") report("ready");
          else if (worker.state === "redundant") report("error");
        };
        worker.addEventListener("statechange", update, { signal });
        update();
      } catch { report("error"); }
    };
    void fetch("/offline-info.json", { signal }).then(async response => {
      if (!response.ok) return;
      const info = await response.json();
      if (!signal.aborted && Number.isFinite(info.bytes) && info.bytes > 0) {
        setSize((info.bytes / 1024 ** 2).toFixed(1) + " MiB");
      }
    }).catch(() => {});
    void watch();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [attempt]);
  return {
    enabled, status, size,
    retry: () => { setStatus("installing"); setAttempt(current => current + 1); },
  };
}
