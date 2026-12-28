function element<T extends HTMLElement>(id: string) {
  const el = document.querySelector<T>(id);
  if (!el) throw Error("Missing notification control");
  return el;
}
const button = element<HTMLButtonElement>("#push");
const status = element("#push-status");
let current: { owner: string; key: string } | undefined;
let registration: ServiceWorkerRegistration | undefined;
let enabled = false;
let busy = false;
const available =
  "serviceWorker" in navigator &&
  "PushManager" in window &&
  "Notification" in window;

function show(on: boolean, text = "") {
  enabled = on;
  button.setAttribute("aria-pressed", String(on));
  button.textContent = on ? "通知 ON" : "通知 OFF";
  button.setAttribute("aria-label", "この端末の通知");
  status.textContent = text;
}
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

export async function configurePush(owner?: string, key?: string) {
  if (!owner || !key || !available) {
    current = undefined;
    button.hidden = true;
    show(false);
    return;
  }
  if (current?.owner === owner && current.key === key) return;
  const config = { owner, key };
  current = config;
  button.hidden = true;
  show(false);
  try {
    const reg = await navigator.serviceWorker.register("/sw.js", {
      updateViaCache: "none",
    });
    await navigator.serviceWorker.ready;
    if (current !== config) return;
    registration = reg;
    const granted = Notification.permission === "granted";
    const sub = granted && (await reg.pushManager.getSubscription());
    const on = sub && (await api(owner, "status", sub));
    if (current !== config) return;
    show(Boolean(on) && granted);
    button.hidden = false;
  } catch {
    if (current === config) {
      current = undefined;
      status.textContent = "通知の設定を確認できませんでした";
    }
  }
}

button.onclick = async () => {
  const config = current,
    reg = registration;
  if (!config || !reg || busy) return;
  busy = true;
  button.disabled = true;
  try {
    if (enabled) {
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await api(config.owner, "disable", sub);
        await sub.unsubscribe();
      }
      if (current === config) show(false);
      return;
    }
    const permission =
      Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
    if (current !== config) return;
    if (permission !== "granted") {
      show(
        false,
        permission === "denied" ? "ブラウザの設定で通知を許可してください" : "",
      );
      return;
    }
    const sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: config.key,
    });
    if (current !== config) return;
    const on = await api(config.owner, "enable", sub);
    if (current === config) show(on);
  } catch {
    if (current === config)
      status.textContent = "通知の変更を確認できません。再度お試しください";
  } finally {
    busy = false;
    button.disabled = false;
  }
};
