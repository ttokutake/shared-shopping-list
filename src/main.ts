import {
  type Change,
  day,
  type Item,
  purchaseRetention,
  type Snapshot,
  today,
  visible,
} from "./model.ts";

import { configurePush } from "./notifications.ts";

// iOS can pan and shrink the visual viewport without resizing the layout viewport.
const viewport = window.visualViewport;
if (viewport) {
  const fitScreen = () => {
    const style = document.documentElement.style;
    if (viewport.scale !== 1) {
      style.removeProperty("--viewport-height");
      style.removeProperty("--viewport-top");
      return;
    }
    style.setProperty("--viewport-height", `${viewport.height}px`);
    style.setProperty("--viewport-top", `${viewport.offsetTop}px`);
  };
  viewport.addEventListener("resize", fitScreen);
  viewport.addEventListener("scroll", fitScreen);
  window.addEventListener("pageshow", fitScreen);
  fitScreen();
}

function required<T extends Element>(value: T | null) {
  if (!value) throw Error("Missing element");
  return value;
}
const form = required(document.querySelector("form"));
const fields = required(document.querySelector("fieldset"));
const title = required(document.querySelector<HTMLInputElement>("#name"));
const note = required(document.querySelector<HTMLTextAreaElement>("#note"));
const noteField = required(
  document.querySelector<HTMLLabelElement>("#note-field"),
);
const attach = required(document.querySelector<HTMLButtonElement>("#attach"));
function expandNote(open: boolean) {
  noteField.hidden = !open;
  attach.setAttribute("aria-expanded", String(open));
  attach.textContent = open
    ? "閉じる"
    : note.value.trim()
      ? "メッセージあり"
      : "メッセージを添える";
}
attach.onclick = () => {
  expandNote(Boolean(noteField.hidden));
  if (!noteField.hidden) note.focus();
};
form.onreset = () => {
  note.value = "";
  expandNote(false);
};
const due = required(document.querySelector<HTMLInputElement>("#due"));
const dateValue = required(document.querySelector("#date-value"));
const clearDate = required(
  document.querySelector<HTMLButtonElement>("#clear-date"),
);
function showDate() {
  dateValue.textContent = due.value.replaceAll("-", "/") || "なし";
  clearDate.hidden = !due.value;
}
due.oninput = showDate;
due.onclick = () => {
  // Keep the native input usable even when embedded browsers restrict showPicker.
  if (!navigator.userActivation?.isActive) return;
  try {
    due.showPicker?.();
  } catch (error) {
    if (!(error instanceof DOMException)) throw error;
  }
};
clearDate.onclick = () => {
  due.value = "";
  // WebKit may retain an invalid form state after clearing a date with min.
  due.setCustomValidity("");
  showDate();
  title.focus();
};
const message = required(document.querySelector<HTMLElement>("#message"));
const sections = document.querySelectorAll("section");
const template = required(document.querySelector("template"));
let data: Snapshot | undefined;
let pending: Change | undefined;
let owner: string | undefined;
let baseline = 0;
let poll = 0;
let expiration = 0;
let interval = 10000;
let active: AbortController | undefined;
const now = () => baseline + performance.now();
const dateText = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
});

function row(item: Item) {
  const li = template.content.firstElementChild?.cloneNode(
    true,
  ) as HTMLLIElement;
  required(li.querySelector("strong")).textContent = item.name;
  if (item.message) {
    const detail = required(li.querySelector<HTMLElement>(".note"));
    detail.textContent = item.message;
    detail.hidden = false;
  }
  const date = required(li.querySelector("time"));
  if (item.due === null) {
    date.replaceWith("期限なし");
  } else {
    date.dateTime = item.due;
    const current = today(now());
    const when =
      item.due === current
        ? "今日"
        : item.due === today(now() + day)
          ? "明日"
          : dateText.format(new Date(item.due));
    date.textContent = `${when}まで`;
    date.classList.toggle("soon", item.due <= current);
  }
  required(li.querySelector("span")).textContent = item.author;
  const toggle = required(li.querySelector<HTMLButtonElement>(".toggle"));
  const { id, version } = item;
  toggle.textContent = item.bought === null ? "買ったよ" : "取り消す";
  toggle.onclick = () =>
    submit({ kind: item.bought === null ? "buy" : "undo", id, version });
  required(li.querySelector<HTMLButtonElement>(".remove")).onclick = () => {
    if (confirm(`「${item.name}」を削除しますか？`))
      submit({ kind: "delete", id, version });
  };
  return li;
}
function clear() {
  void configurePush();
  clearTimeout(expiration);
  fields.disabled = true;
  data = undefined;
  for (const section of sections) {
    section.hidden = true;
    required(section.querySelector("ul")).replaceChildren();
  }
  message.replaceChildren();
}
function draw() {
  if (!data) return;
  clearTimeout(expiration);
  const time = now();
  const items = visible(data.items, time);
  const current = today(time);
  due.min = current;
  showDate();
  message.textContent = items.length ? "" : "買うものはありません";
  fields.disabled = false;
  sections.forEach((section, index) => {
    const group = items.filter((i) => Number(i.bought !== null) === index);
    section.hidden = !group.length;
    required(section.querySelector("span")).textContent = String(group.length);
    required(section.querySelector("ul")).replaceChildren(...group.map(row));
  });
  const midnight = Date.parse(current) + 15 * 3600000;
  const expiry = items.reduce(
    (t, i) =>
      i.bought === null ? t : Math.min(t, i.bought + purchaseRetention),
    midnight,
  );
  expiration = window.setTimeout(draw, Math.ceil(expiry - time));
}
function submit(change: Change) {
  if (!data || pending) return;
  pending = change;
  owner = data.viewer;
  fields.disabled = true;
  for (const b of document.querySelectorAll<HTMLButtonElement>("li button"))
    b.disabled = true;
  void sync();
}
form.onsubmit = (e) => {
  e.preventDefault();
  if (!title.value.trim()) {
    title.focus();
    return;
  }
  submit({
    kind: "add",
    name: title.value.trim(),
    message: note.value.trim(),
    due: due.value || null,
    id: crypto.randomUUID(),
    issued: Math.floor(now()),
  });
};
let refreshRequested = false;
async function sync() {
  refreshRequested = false;
  clearTimeout(poll);
  active?.abort();
  if (document.hidden) return;
  const controller = new AbortController();
  active = controller;
  const timeout = setTimeout(() => controller.abort("timeout"), 10000);
  let login = false;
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
    if (res.status === 400 || login) pending = undefined;
    if (!res.ok) throw Error();
    const result: Snapshot = await res.json();
    if (active !== controller) return;
    if (change?.kind === "add") {
      form.reset();
    }
    pending = undefined;
    const changed =
      !data ||
      JSON.stringify(data.items) !== JSON.stringify(result.items) ||
      data.viewer !== result.viewer;
    data = result;
    void configurePush(result.viewer, result.pushKey);
    baseline = result.now - performance.now();
    if (changed || change) draw();
    interval = change || changed ? 10000 : Math.min(60000, interval * 2);
    poll = window.setTimeout(sync, refreshRequested ? 0 : interval);
  } catch {
    if (active !== controller) return;
    clear();
    // Keep the draft, but make room for retry when the keyboard is open.
    if (!login) expandNote(false);
    if (login) {
      form.reset();
      showDate();
    }
    const button = document.createElement("button");
    message.textContent = login
      ? "ログインを確認してください"
      : "通信に失敗しました";
    button.textContent = login ? "再ログイン" : "再試行";
    button.onclick = () => {
      button.disabled = true;
      if (login) location.reload();
      else void sync();
    };
    message.append(button);
    message.scrollIntoView({ block: "nearest" });
  } finally {
    if (active === controller) active = undefined;
    clearTimeout(timeout);
  }
}
function hide() {
  clearTimeout(poll);
  active?.abort();
  active = undefined;
  clear();
}
document.addEventListener("visibilitychange", () =>
  document.hidden ? hide() : sync(),
);
window.addEventListener("pagehide", hide);
window.addEventListener("pageshow", (e) => {
  if (e.persisted) void sync();
});
window.addEventListener("online", sync);
navigator.serviceWorker?.addEventListener("message", (event) => {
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
});
void sync();
