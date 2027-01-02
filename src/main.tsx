import {
  lazy,
  type RefObject,
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";
import { NameEditor, RemoveButton } from "./dialogs.tsx";
import { day, type Item, purchaseRetention, today, visible } from "./model.ts";
import { useNotifications } from "./notifications.ts";
import { useList } from "./sync.ts";

const Flyers = lazy(() =>
  import("./flyers/today.tsx").catch(() => ({
    default: () => (
      <div role="alert">
        チラシを読み込めませんでした。
        <button type="button" onClick={() => location.reload()}>
          再読み込み
        </button>
      </div>
    ),
  })),
);
type List = ReturnType<typeof useList>;
// iOS では layout viewport のサイズを変えずに visual viewport だけが移動・縮小することがある。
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

const dateText = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  weekday: "short",
  timeZone: "Asia/Tokyo",
});
function Deadline({ due, time }: { due: Item["due"]; time: number }) {
  if (due === null) return "いつでもOK";
  const current = today(time);
  const when =
    due === current
      ? "今日"
      : due === today(time + day)
        ? "明日"
        : dateText.format(new Date(due));
  return (
    <time dateTime={due} className={due <= current ? "soon" : undefined}>
      {when}まで
    </time>
  );
}

function Section({
  done,
  items,
  time,
  list,
}: {
  done: boolean;
  items: Item[];
  time: number;
  list: List;
}) {
  const group = items.filter((i) => (i.bought !== null) === done);
  return (
    <section hidden={!group.length} className={done ? "done" : undefined}>
      <h2>
        {done ? "購入済み" : "買うもの"} <span>{group.length}</span>
      </h2>
      <ul>
        {group.map((item) => {
          const { id, version } = item;
          // 再取得を挟んでも、確認はこのバージョンだけに有効。
          return (
            <li key={`${id}:${version}`}>
              <div>
                <strong>{item.name}</strong>
                {item.message && <p className="note">{item.message}</p>}
                <small>
                  <Deadline due={item.due} time={time} />
                  <span>{item.author}</span>
                </small>
              </div>
              <button
                type="button"
                className="toggle"
                disabled={list.submitting}
                onClick={() =>
                  list.submit({ kind: done ? "undo" : "buy", id, version })
                }
              >
                {done ? "取り消す" : "買ったよ"}
              </button>
              <RemoveButton
                name={item.name}
                disabled={list.submitting}
                remove={() => list.submit({ kind: "delete", id, version })}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function AddForm({
  list,
  current,
  pane,
}: {
  list: List;
  current: string;
  pane: RefObject<HTMLElement | null>;
}) {
  const form = useRef<HTMLFormElement>(null);
  const title = useRef<HTMLInputElement>(null);
  const date = useRef<HTMLInputElement>(null);
  const [due, setDue] = useState("");
  useLayoutEffect(() => {
    const el = form.current;
    if (!el) return;
    const observer = new ResizeObserver(() =>
      pane.current?.style.setProperty("--form-height", `${el.offsetHeight}px`),
    );
    observer.observe(el, { box: "border-box" });
    return () => observer.disconnect();
  }, [pane]);
  return (
    <form
      ref={form}
      id="add"
      aria-label="品物を追加"
      hidden={list.flyers || list.returning || !list.author}
      onSubmit={(e) => {
        e.preventDefault();
        if (!list.author) return;
        const name = title.current?.value.trim();
        if (!name) {
          title.current?.focus();
          return;
        }
        list.submit({
          kind: "add",
          name,
          author: list.author,
          due: due || null,
          id: crypto.randomUUID(),
          issued: Math.floor(list.now()),
        });
      }}
    >
      <fieldset disabled={!list.author || list.submitting}>
        <div className="item-input">
          <label htmlFor="name">品名</label>
          <input
            id="name"
            ref={title}
            required
            pattern=".*\S.*"
            maxLength={80}
            placeholder="例：牛乳"
            autoComplete="off"
          />
        </div>
        <div className="deadline">
          <label htmlFor="due">いつまでに</label>
          <div className="date-field">
            <div className="picker">
              <input
                type="date"
                ref={date}
                id="due"
                aria-describedby="date-value"
                value={due}
                min={current}
                onChange={(e) => setDue(e.currentTarget.value)}
                onClick={(e) => {
                  if (!navigator.userActivation?.isActive) return;
                  try {
                    e.currentTarget.showPicker?.();
                  } catch (error) {
                    if (!(error instanceof DOMException)) throw error;
                  }
                }}
              />
              <span id="date-value">
                {due.replaceAll("-", "/") || "いつでもOK"}
              </span>
              <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                stroke="currentColor"
                strokeWidth="1.8"
                fill="none"
                strokeLinecap="round"
              >
                <rect x="3" y="5" width="18" height="16" rx="3" />
                <path d="M7 3v4m10-4v4M3 10h18" />
              </svg>
            </div>
            <button
              type="button"
              id="clear-date"
              aria-label="期限を「いつでもOK」に戻す"
              hidden={!due}
              onClick={() => {
                setDue("");
                date.current?.setCustomValidity("");
                title.current?.focus();
              }}
            >
              ×
            </button>
          </div>
        </div>
        <button type="submit" aria-label="追加">
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            width="24"
            height="24"
            stroke="currentColor"
            strokeWidth="2.3"
            strokeLinecap="round"
          >
            <path d="M4 12h16M12 4v16" />
          </svg>
        </button>
      </fieldset>
    </form>
  );
}

function App() {
  const list = useList();
  const pane = useRef<HTMLElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const session = list.author ? list.data : undefined;
  const push = useNotifications(session?.owner, session?.pushKey);
  const { flyers, returning } = list;
  const data = flyers || returning ? undefined : session;
  const [, redraw] = useState(0);
  const time = list.now();
  const current = today(time);
  const items = data ? visible(data.items, time) : [];
  const expiry = items.reduce(
    (t, i) =>
      i.bought === null ? t : Math.min(t, i.bought + purchaseRetention),
    Date.parse(current) + 15 * 3600000,
  );
  useLayoutEffect(() => {
    if (!data) return;
    const timer = window.setTimeout(
      () => redraw((v) => v + 1),
      Math.ceil(expiry - time),
    );
    return () => clearTimeout(timer);
  }, [data, expiry, time]);
  useLayoutEffect(() => {
    if (list.error) message.current?.scrollIntoView({ block: "nearest" });
  }, [list.error]);
  const login = list.error === "login";
  return (
    <>
      <main
        ref={pane}
        className={flyers ? "list-pane browsing" : "list-pane"}
        aria-label={flyers ? "チラシ" : "買い物リスト"}
      >
        <header>
          <h1>
            <svg
              aria-hidden="true"
              viewBox="0 0 32 32"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M4 13h24l-3 13a2 2 0 0 1-2 1H9a2 2 0 0 1-2-1zM2 13h28M9 13l5-9m9 9-5-9m-6 14v4m8-4v4" />
            </svg>
            Shopping Hub
          </h1>
          <div className="header-actions" hidden={flyers || returning}>
            <NameEditor
              key={list.session}
              ready={!flyers && !returning && !!list.data && !list.submitting}
              author={list.author}
              save={list.save}
            />
            <button
              type="button"
              id="push"
              aria-pressed={push.enabled}
              aria-label="この端末の通知"
              hidden={push.hidden}
              disabled={push.busy}
              onClick={push.toggle}
            >
              {push.enabled ? "通知 ON" : "通知 OFF"}
            </button>
          </div>
          <div className="hub-tabs" role="tablist" aria-label="Shopping Hub">
            {["買い物リスト", "チラシ"].map((title, index) => {
              const selected = flyers === (index === 1);
              return (
                <button
                  key={title}
                  type="button"
                  role="tab"
                  id={`hub-${index}`}
                  aria-controls="hub-panel"
                  aria-selected={selected}
                  disabled={list.submitting}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => list.switchTab(index === 1)}
                  onKeyDown={(e) => {
                    if (e.altKey || e.metaKey || e.ctrlKey) return;
                    const next =
                      e.key === "Home"
                        ? 0
                        : e.key === "End"
                          ? 1
                          : ["ArrowLeft", "ArrowRight"].includes(e.key)
                            ? 1 - index
                            : undefined;
                    if (next === undefined) return;
                    e.preventDefault();
                    list.switchTab(next === 1);
                    document.getElementById(`hub-${next}`)?.focus();
                  }}
                >
                  {title}
                </button>
              );
            })}
          </div>
        </header>
        <div
          role="tabpanel"
          id="hub-panel"
          aria-labelledby={flyers ? "hub-1" : "hub-0"}
        >
          {flyers ? (
            <Suspense
              fallback={
                <div role="status" aria-label="チラシを読み込み中">
                  <span className="spinner" aria-hidden="true" />
                </div>
              }
            >
              <Flyers />
            </Suspense>
          ) : (
            <>
              <div id="push-status" role="status">
                {push.status}
              </div>
              <div id="message" role="status" ref={message}>
                {list.error ? (
                  <>
                    {login
                      ? "ログインを確認してください"
                      : "通信に失敗しました"}
                    <button
                      type="button"
                      disabled={list.submitting}
                      onClick={list.retry}
                    >
                      {login ? "再ログイン" : "再試行"}
                    </button>
                  </>
                ) : !data ? (
                  <>
                    <span className="spinner" aria-hidden="true" />
                    <span className="sr-only">読み込み中…</span>
                  </>
                ) : !items.length ? (
                  "買うものはありません"
                ) : null}
              </div>
              {[false, true].map((done) => (
                <Section
                  key={`${list.session}:${done}`}
                  done={done}
                  items={items}
                  time={time}
                  list={list}
                />
              ))}
            </>
          )}
        </div>
      </main>
      <AddForm key={list.formId} list={list} current={current} pane={pane} />
    </>
  );
}

const root = document.getElementById("root");
if (!root) throw Error("Missing root");
createRoot(root).render(<App />);
