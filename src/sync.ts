import { useState, useSyncExternalStore } from "react";
import { type Change, normalizeName, type Snapshot } from "./model.ts";

type View = {
  data?: Snapshot;
  author?: string;
  submitting: boolean;
  error?: "login" | "network";
  formId: number;
  session: number;
};

const initial: View = { submitting: false, formId: 0, session: 0 };
const nameKey = (id: string) => `shopping.name.${id}`;
function readName(owner: string) {
  try {
    return normalizeName(localStorage.getItem(nameKey(owner)));
  } catch {
    return undefined;
  }
}

// One request coordinator per mounted list. Mark writes pending synchronously,
// even if several events arrive before React commits the next render.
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
    if (!view.data || !view.author || pending || document.hidden) return;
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
    if (document.hidden) return;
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
      // A read started on the previous network can still fail after going online.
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
    const events = new AbortController();
    const options = { signal: events.signal };
    document.addEventListener(
      "visibilitychange",
      () => (document.hidden ? hide() : resume()),
      options,
    );
    window.addEventListener("storage", storage, options);
    window.addEventListener("pagehide", hide, options);
    window.addEventListener(
      "pageshow",
      (e) => {
        if (e.persisted) resume();
      },
      options,
    );
    window.addEventListener(
      "online",
      () => {
        if (pending || document.hidden) return;
        if (active) reconnected = true;
        else void sync();
      },
      options,
    );
    navigator.serviceWorker?.addEventListener(
      "message",
      (event) => {
        if (
          event.origin !== location.origin ||
          event.data !== "list-changed" ||
          document.hidden ||
          (pending && !active)
        )
          return;
        // A push must never abort an in-flight purchase or retry a failed submission.
        if (active) refreshRequested = true;
        else void sync();
      },
      options,
    );
    void sync();
    return () => {
      notify = undefined;
      events.abort();
      clearTimeout(poll);
      active?.abort();
      active = undefined;
    };
  }
  return { subscribe, snapshot: () => view, save, submit, retry, now };
}

export function useList() {
  const [{ subscribe, snapshot, save, submit, retry, now }] =
    useState(createList);
  const view = useSyncExternalStore(subscribe, snapshot);
  return { ...view, save, submit, retry, now };
}
