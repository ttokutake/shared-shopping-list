import { useLayoutEffect, useRef, useState } from "react";

const available =
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

async function api(
  owner: string,
  action: string,
  subscription: PushSubscription,
) {
  const res = await fetch("/api/push", {
    method: "POST",
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(8000),
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ owner, action, subscription }),
  });
  if (res.status === 409) {
    // Never transfer a subscription to another account on a shared device.
    await subscription.unsubscribe();
    throw Error();
  }
  if (!res.ok) throw Error();
  return (await res.json()).enabled === true;
}

export function useNotifications(owner?: string, key?: string) {
  const [registration, setRegistration] = useState<ServiceWorkerRegistration>();
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const current = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setRegistration(undefined);
    setStatus("");
    setEnabled(false);
    setBusy(false);
    if (!owner || !key || !available) return;
    const controller = new AbortController();
    current.current = controller;
    const { signal } = controller;
    async function check(account: string) {
      try {
        const reg = await navigator.serviceWorker.register("/sw.js", {
          updateViaCache: "none",
        });
        await navigator.serviceWorker.ready;
        if (signal.aborted) return;
        const sub =
          Notification.permission === "granted" &&
          (await reg.pushManager.getSubscription());
        if (signal.aborted) return;
        const on = sub && (await api(account, "status", sub));
        if (signal.aborted) return;
        setEnabled(Boolean(on));
        setRegistration(reg);
      } catch {
        if (!signal.aborted) setStatus("通知の設定を確認できませんでした");
      }
    }
    void check(owner);
    return () => controller.abort();
  }, [owner, key]);
  async function toggle() {
    const signal = current.current?.signal;
    if (!owner || !key || !registration || !signal || signal.aborted || busy)
      return;
    setBusy(true);
    setStatus("");
    try {
      if (enabled) {
        const sub = await registration.pushManager.getSubscription();
        if (signal.aborted) return;
        if (sub) {
          await api(owner, "disable", sub);
          await sub.unsubscribe();
        }
        if (!signal.aborted) setEnabled(false);
        return;
      }
      const permission =
        Notification.permission === "default"
          ? await Notification.requestPermission()
          : Notification.permission;
      if (signal.aborted) return;
      if (permission !== "granted") {
        if (permission === "denied")
          setStatus("ブラウザの設定で通知を許可してください");
        return;
      }
      const sub = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key,
      });
      if (signal.aborted) return;
      const on = await api(owner, "enable", sub);
      if (!signal.aborted) setEnabled(on);
    } catch {
      if (!signal.aborted)
        setStatus("通知の変更を確認できません。再度お試しください");
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return {
    enabled,
    busy,
    status,
    toggle,
    hidden: !owner || !key || !registration,
  };
}
