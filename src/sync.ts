import { useSyncExternalStore } from "react";
import { stores } from "./flyers/stores.ts";
import { type Change, normalizeName, type Snapshot } from "./model.ts";

const onFlyers = () => stores.some((store) => location.hash === `#${store.id}`);
type View = {
  flyers: boolean;
  returning?: boolean;
  data?: Snapshot;
  author?: string;
  submitting: boolean;
  error?: "login" | "network";
  formId: number;
  session: number;
};

const initial: View = {
  flyers: onFlyers(),
  submitting: false,
  formId: 0,
  session: 0,
};
const nameKey = (id: string) => `shopping.name.${id}`;
function readName(owner: string) {
  try {
    return normalizeName(localStorage.getItem(nameKey(owner)));
  } catch {
    return undefined;
  }
}

// リクエストはページごとに1か所で調整する。React が次の描画を反映する前に
// 複数のイベントが届いても対応できるよう、書き込み中のフラグを同期的に立てる。
function createList() {
  let notify: (() => void) | undefined;
  let view = initial;
  function update(fields: Partial<View>) {
    view = { ...view, ...fields };
    notify?.();
  }
  let pending: Change | undefined;
  let owner: string | undefined;
  let baseline = 0;
  let poll = 0;
  let interval = 10000;
  let active: AbortController | undefined;
  const now = () => baseline + performance.now();
  function save(name: string) {
    if (!view.data || pending) return;
    localStorage.setItem(nameKey(view.data.owner), name);
    update({ author: name });
  }
  function storage(event: StorageEvent) {
    if (
      !view.data ||
      pending ||
      (event.key !== null && event.key !== nameKey(view.data.owner))
    )
      return;
    update({ author: readName(view.data.owner), session: view.session + 1 });
  }
  function submit(change: Change) {
    if (
      !view.data ||
      !view.author ||
      pending ||
      document.hidden ||
      view.flyers ||
      view.returning
    )
      return;
    pending = change;
    update({ submitting: true });
    void sync();
  }
  let refreshRequested = false;
  let reconnected = false;
  async function sync(retrying = false) {
    reconnected = false;
    clearTimeout(poll);
    refreshRequested = false;
    active?.abort();
    if (document.hidden || view.flyers) return;
    const controller = new AbortController();
    active = controller;
    const timeout = setTimeout(() => controller.abort("timeout"), 10000);
    let login = false;
    let canRetryRead = !pending && !retrying;
    try {
      const change = pending;
      const res = await fetch("/api/list", {
        cache: "no-store",
        redirect: "manual",
        signal: controller.signal,
        ...(change
          ? {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ ...change, owner }),
            }
          : {}),
      });
      login =
        [0, 401, 403].includes(res.status) ||
        res.headers.get("content-type")?.includes("text/html") === true;
      if (active !== controller) return;
      if (login) {
        pending = undefined;
        owner = undefined;
      }
      if (res.status === 400) pending = undefined;
      if (!res.ok) throw Error();
      const result: Snapshot = await res.json();
      canRetryRead = false;
      if (active !== controller) return;
      const switched = owner !== result.owner;
      const changed =
        switched ||
        !view.data ||
        JSON.stringify(view.data.items) !== JSON.stringify(result.items);
      owner = result.owner;
      pending = undefined;
      baseline = result.now - performance.now();
      update({
        data: result,
        returning: false,
        submitting: false,
        error: undefined,
        author:
          switched || !view.data || change ? readName(owner) : view.author,
        session: switched ? view.session + 1 : view.session,
        formId:
          switched || change?.kind === "add" ? view.formId + 1 : view.formId,
      });
      interval = change || changed ? 10000 : Math.min(60000, interval * 2);
      poll = window.setTimeout(sync, refreshRequested ? 0 : interval);
    } catch (error) {
      if (active !== controller) return;
      // 回線復帰後でも、切り替え前の回線で始めた読み取りは失敗することがある。
      if (
        canRetryRead &&
        !login &&
        reconnected &&
        (error instanceof TypeError || controller.signal.reason === "timeout")
      ) {
        void sync(true);
        return;
      }
      update({
        data: undefined,
        returning: false,
        author: undefined,
        error: login ? "login" : "network",
        session: view.session + 1,
        formId: login ? view.formId + 1 : view.formId,
        submitting: false,
      });
    } finally {
      if (active === controller) active = undefined;
      clearTimeout(timeout);
    }
  }
  function hide() {
    clearTimeout(poll);
    active?.abort();
    active = undefined;
    update({ data: undefined, author: undefined, error: undefined });
  }
  function resume() {
    if (!active) void sync();
  }
  function retry() {
    if (active || !view.error) return;
    if (view.error === "login") location.reload();
    else {
      update({ submitting: true });
      void sync();
    }
  }
  function subscribe(listener: () => void) {
    notify = listener;
    return () => {
      notify = undefined;
    };
  }
  // ページごとにリストは1つ。React のマウント前に初回の読み取りを始める。
  document.addEventListener("visibilitychange", () =>
    document.hidden ? hide() : resume(),
  );
  window.addEventListener("storage", storage);
  window.addEventListener("pagehide", hide);
  window.addEventListener("pageshow", (e) => {
    if (e.persisted) resume();
  });
  window.addEventListener("online", () => {
    if (pending || document.hidden) return;
    if (active) reconnected = true;
    else void sync();
  });
  navigator.serviceWorker?.addEventListener("message", (event) => {
    if (
      event.origin !== location.origin ||
      event.data !== "list-changed" ||
      document.hidden ||
      (pending && !active)
    )
      return;
    // プッシュ受信時に処理中の購入を中断したり、失敗した送信を再試行したりしない。
    if (active) refreshRequested = true;
    else void sync();
  });
  // 表示していない一覧の定期取得を止める。未確定の書き込みは中断・再送しない。
  let lastStore = `#${stores[0].id}`;
  function switchTab(flyers: boolean) {
    if (flyers === view.flyers) return;
    if (view.submitting) {
      history.replaceState(null, "", "/");
      return;
    }
    if (flyers) {
      if (onFlyers()) lastStore = location.hash;
      history.replaceState(null, "", lastStore);
      clearTimeout(poll);
      active?.abort();
      active = undefined;
      update({ flyers: true });
    } else {
      if (onFlyers()) lastStore = location.hash;
      history.replaceState(null, "", "/");
      // チラシを見ている間に画面が隠れると、通信エラーの表示もいったん消える。
      // 結果不明の操作は同じ ID のまま、本人の再試行を待つ。
      if (pending) {
        update({ flyers: false, error: "network" });
        return;
      }
      update({ flyers: false, returning: true, error: undefined });
      resume();
    }
  }
  window.addEventListener("hashchange", () => switchTab(onFlyers()));
  void sync();
  return {
    switchTab,
    subscribe,
    snapshot: () => view,
    save,
    submit,
    retry,
    now,
  };
}

const { switchTab, subscribe, snapshot, save, submit, retry, now } =
  createList();

export function useList() {
  const view = useSyncExternalStore(subscribe, snapshot);
  return { ...view, switchTab, save, submit, retry, now };
}
