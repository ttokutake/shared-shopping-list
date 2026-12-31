import {
  type Change,
  day,
  type Item,
  normalizeName,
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
    document.documentElement.classList.toggle(
      "compact",
      viewport.scale === 1 && viewport.height < 400,
    );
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
const form = required(document.querySelector<HTMLFormElement>("#add"));
// Keep focused list controls above the sticky form as its height changes.
const listPane = required(document.querySelector("main"));
new ResizeObserver(() => {
  listPane.style.setProperty("--form-height", `${form.offsetHeight}px`);
}).observe(form, { box: "border-box" });
const fields = required(document.querySelector("fieldset"));
const title = required(document.querySelector<HTMLInputElement>("#name"));
const due = required(document.querySelector<HTMLInputElement>("#due"));
const dateValue = required(document.querySelector("#date-value"));
const clearDate = required(
  document.querySelector<HTMLButtonElement>("#clear-date"),
);
function showDate() {
  dateValue.textContent = due.value.replaceAll("-", "/") || "いつでもOK";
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
const nameDialog = required(
  document.querySelector<HTMLDialogElement>("#name-dialog"),
);
const profileTitle = required(document.querySelector("#profile-title"));
const editor = required(document.querySelector<HTMLFormElement>("#profile"));
const displayName = required(
  document.querySelector<HTMLInputElement>("#display"),
);
const editName = required(
  document.querySelector<HTMLButtonElement>("#edit-name"),
);
const cancel = required(document.querySelector<HTMLButtonElement>("#cancel"));
const save = required(document.querySelector<HTMLButtonElement>("#save"));
const nameError = required(document.querySelector("#name-error"));
let author: string | undefined;
let registrationDraft: { owner: string; name: string } | undefined;
const nameKey = (id: string) => `shopping.name.${id}`;
function closeEditor() {
  nameDialog.close();
  if (data && author) editName.focus({ preventScroll: true });
  displayName.value = "";
  nameError.textContent = "";
}
function edit() {
  if (!data || pending || nameDialog.open || deleteDialog.open) return;
  profileTitle.textContent = author ? "名前変更" : "表示名の登録";
  displayName.value =
    author ??
    (registrationDraft?.owner === data.owner ? registrationDraft.name : "");
  registrationDraft = undefined;
  save.textContent = author ? "保存" : "登録";
  cancel.hidden = !author;
  nameDialog.showModal();
  displayName.focus();
}
editName.onclick = edit;
function cancelEdit() {
  if (author) closeEditor();
}
cancel.onclick = cancelEdit;
nameDialog.oncancel = (e) => {
  e.preventDefault();
  cancelEdit();
};
const deleteDialog = required(
  document.querySelector<HTMLDialogElement>("#delete-dialog"),
);
const deleteItem = required(document.querySelector("#delete-item"));
const keep = required(document.querySelector<HTMLButtonElement>("#keep"));
const confirmDelete = required(
  document.querySelector<HTMLButtonElement>("#confirm-delete"),
);
let removal:
  | { id: string; version: number; trigger: HTMLButtonElement }
  | undefined;

function closeRemoval() {
  const target = removal;
  if (!target) return;
  removal = undefined;
  deleteDialog.close();
  deleteItem.textContent = "";
  if (target.trigger.isConnected) target.trigger.focus({ preventScroll: true });
}
keep.onclick = closeRemoval;
deleteDialog.oncancel = (e) => {
  e.preventDefault();
  closeRemoval();
};
confirmDelete.onclick = () => {
  if (!removal || !deleteDialog.open) return;
  const { id, version } = removal;
  closeRemoval();
  submit({ kind: "delete", id, version });
};

// Keep Tab inside the modal even when the browser normally skips buttons.
for (const dialog of [nameDialog, deleteDialog]) {
  dialog.onkeydown = (e) => {
    if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    const controls = Array.from(
      dialog.querySelectorAll<HTMLElement>("input:enabled, button:enabled"),
    ).filter((el) => !el.hidden);
    const index = controls.findIndex((el) => el.matches(":focus"));
    controls[
      (index + (e.shiftKey ? -1 : 1) + controls.length) % controls.length
    ].focus();
  };
}
function showList() {
  if (!data || !author) return;
  form.hidden = editName.hidden = false;
  void configurePush(data.owner, data.pushKey);
  draw();
}
function loadName() {
  if (!data) return;
  try {
    author = normalizeName(localStorage.getItem(nameKey(data.owner)));
  } catch {
    author = undefined;
  }
  if (!author) {
    editName.hidden = form.hidden = true;
    edit();
    return;
  }
  registrationDraft = undefined;
  showList();
}
window.addEventListener("storage", (event) => {
  if (!data || (event.key !== null && event.key !== nameKey(data.owner)))
    return;
  closeRemoval();
  // Another tab saved or cleared this browser's name. Never reissue a mutation.
  closeEditor();
  if (pending) return;
  loadName();
});
editor.onsubmit = (e) => {
  e.preventDefault();
  if (!data || !nameDialog.open || pending) return;
  const name = normalizeName(displayName.value);
  if (!name) {
    nameError.textContent = "表示名を確認してください";
    displayName.focus();
    return;
  }
  try {
    localStorage.setItem(nameKey(data.owner), name);
  } catch {
    nameError.textContent =
      "このブラウザでサイトデータの保存を許可してください";
    return;
  }
  author = name;
  showList();
  closeEditor();
};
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
    date.replaceWith("いつでもOK");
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
  const remove = required(li.querySelector<HTMLButtonElement>(".remove"));
  // A refresh replaces every row. Keep the confirmation only for the
  // same unchanged item, even if another row has the same name.
  if (removal?.id === id && removal.version === version)
    removal.trigger = remove;
  remove.onclick = () => {
    if (!data || !author || pending || nameDialog.open || deleteDialog.open)
      return;
    removal = { id, version, trigger: remove };
    deleteItem.textContent = item.name;
    deleteDialog.showModal();
    keep.focus();
  };
  return li;
}
function clear() {
  closeRemoval();
  void configurePush();
  clearTimeout(expiration);
  fields.disabled = true;
  data = undefined;
  author = undefined;
  closeEditor();
  editName.hidden = form.hidden = true;
  for (const section of sections) {
    section.hidden = true;
    required(section.querySelector("ul")).replaceChildren();
  }
  message.replaceChildren();
}
function draw() {
  if (!data || !author) return;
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
  if (removal && !removal.trigger.isConnected) closeRemoval();
  const midnight = Date.parse(current) + 15 * 3600000;
  const expiry = items.reduce(
    (t, i) =>
      i.bought === null ? t : Math.min(t, i.bought + purchaseRetention),
    midnight,
  );
  expiration = window.setTimeout(draw, Math.ceil(expiry - time));
}
function submit(change: Change) {
  if (!data || !author || pending || nameDialog.open || deleteDialog.open)
    return;
  pending = change;
  owner = data.owner;
  fields.disabled = true;
  for (const b of document.querySelectorAll<HTMLButtonElement>("li button"))
    b.disabled = true;
  void sync();
}
form.onsubmit = (e) => {
  e.preventDefault();
  if (!author) return;
  if (!title.value.trim()) {
    title.focus();
    return;
  }
  submit({
    kind: "add",
    author,
    name: title.value.trim(),
    due: due.value || null,
    id: crypto.randomUUID(),
    issued: Math.floor(now()),
  });
};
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
    if (owner && owner !== result.owner) {
      registrationDraft = undefined;
      clear();
      form.reset();
    }
    owner = result.owner;
    if (change?.kind === "add") {
      form.reset();
    }
    pending = undefined;
    const changed =
      !data || JSON.stringify(data.items) !== JSON.stringify(result.items);
    const first = !data;
    data = result;
    baseline = result.now - performance.now();
    if (first || change) loadName();
    else if (changed) draw();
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
    registrationDraft = undefined;
    clear();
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
  if (data && nameDialog.open && !author) {
    registrationDraft = { owner: data.owner, name: displayName.value };
  }
  clear();
}
// Resume events can overlap. Keep the current read or write, including any
// follow-up refresh already requested by a push.
function resume() {
  if (!active) void sync();
}
document.addEventListener("visibilitychange", () =>
  document.hidden ? hide() : resume(),
);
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
  // A push must never abort an in-flight purchase or retry a failed submission.
  if (active) refreshRequested = true;
  else void sync();
});
void sync();
