import {
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import "./today.css";
import { Loading, LoadingContext } from "./loading";
import { Market } from "./market";
import { gardenPrint, gardenThemes, sources } from "./official";
import { Paper } from "./paper";

import { selectedIndex, stores } from "./stores";
import { authorized, useFlyer } from "./use-flyer";

const origins = {
  yaoko: "ヤオコー公式チラシ",
  inageya: "いなげや公式・スマホ版",
  yokado: "イトーヨーカドー公式",
  fuji: "浦和コルソ公式",
  garden: "公式配信「未来のチラシ」",
};
function Viewer({ url, title }: { url: string; title: string }) {
  const printed = url === gardenPrint;
  const frame = useRef<HTMLIFrameElement>(null);
  const [status, setStatus] = useState<"loading" | "slow" | "loaded">(
    "loading",
  );
  useEffect(() => {
    if (status !== "loading") return;
    const timer = window.setTimeout(() => setStatus("slow"), 10500);
    return () => clearTimeout(timer);
  }, [status]);
  useLayoutEffect(() => {
    const page = frame.current;
    if (!page || !printed) return;
    const view = page.parentElement;
    if (!view) return;
    const resize = () =>
      page.style.setProperty("--ratio", String(view.clientWidth / 1152));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(view);
    return () => observer.disconnect();
  }, [printed]);
  return (
    <>
      <div id="notice" role="status">
        {status === "loading" && <Loading />}
        {status === "slow" &&
          (printed ? (
            <>
              読み込みに時間がかかっています。
              <a href={gardenPrint}>印刷版を直接開く</a>
            </>
          ) : (
            "読み込みに時間がかかっています。「公式で開く」もお試しください。"
          ))}
      </div>
      <div id="view">
        <iframe
          ref={frame}
          title={printed ? "未来のチラシ 浦和店 印刷版" : title}
          src={url}
          className={printed ? "printed" : undefined}
          onLoad={() => setStatus("loaded")}
        />
      </div>
    </>
  );
}
type Visit = {
  index: number;
  refresh: boolean;
  selected?: string;
  revision: number;
};

function Shop({
  visit,
  periodRef,
  onPeriod,
}: {
  visit: Visit;
  periodRef: Ref<HTMLSelectElement>;
  onPeriod: (period: string) => void;
}) {
  const { id, name, branch } = stores[visit.index];
  const { issue, viewer, period, pages, error, failed } = useFlyer(
    id,
    visit.refresh,
    visit.selected,
  );
  const title = `${name} ${branch}`;
  if (id === "sundrug")
    return (
      <article id="shop" aria-labelledby="store-name">
        <div className="source">
          <div>
            <h2 id="store-name">{title}</h2>
            <p>イトーヨーカドー浦和店1階</p>
          </div>
          <a id="official" href={sources.sundrug} rel="noreferrer">
            公式で開く
          </a>
        </div>
        <div id="scene" aria-hidden="true">
          <Market />
        </div>
        <p id="notice">
          掲載があるときは公式ページの「チラシ」欄で確認できます。
        </p>
      </article>
    );
  const label = origins[id];
  const url = issue?.pdf ?? sources[id];
  const themes = id === "garden" ? gardenThemes(new Date()) : [];
  const frame = id === "garden" ? gardenPrint : viewer;
  const origin = period ? `${label} ・ ${period}` : label;
  return (
    <article id="shop" aria-labelledby="store-name" data-shop={id}>
      <div className="source">
        <div>
          <h2 id="store-name">{title}</h2>
          <p id="origin">
            {origin}
            {issue &&
              (issue.periods && issue.periods.length > 1 ? (
                <>
                  {" "}
                  <select
                    ref={periodRef}
                    aria-label="チラシの期間"
                    value={issue.period}
                    onChange={(e) => onPeriod(e.currentTarget.value)}
                  >
                    {issue.periods.map(({ value, label }) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                ` ・ ${issue.label}`
              ))}
          </p>
        </div>
        <a id="official" href={url}>
          {issue ? "公式PDF" : "公式で開く"}
          <svg aria-hidden="true" viewBox="0 0 24 24">
            <path d="M5 19 19 5M6 5h13v13" />
          </svg>
        </a>
      </div>
      {error ? (
        <div id="alternative">
          <div id="scene" aria-hidden="true">
            <Market />
          </div>
          <p id="reason" role="status">
            {error}
          </p>
          <a id="go" href={url}>
            {issue
              ? "公式PDFを開く"
              : id === "fuji"
                ? "コルソの新着を開く"
                : "公式チラシを開く"}
          </a>
        </div>
      ) : pages ? (
        <Paper title={title} pages={pages} failed={failed} />
      ) : frame ? (
        <Viewer url={frame} title={origin} />
      ) : (
        <div id="notice" role="status">
          <Loading />
        </div>
      )}
      <nav id="themes" aria-label="浦和店の特集" hidden={!themes.length}>
        {themes.map((item) => (
          <a key={item.href} href={item.href}>
            {item.title}
            <span>{`${item.period} ↗`}</span>
          </a>
        ))}
      </nav>
    </article>
  );
}

const date = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo" });
export default function Flyers() {
  const [visit, setVisit] = useState<Visit>(() => ({
    index: selectedIndex(location.hash),
    refresh: false,
    revision: 0,
  }));
  const periodRef = useRef<HTMLSelectElement>(null);
  const active = visit.index;
  const store = stores[active];
  const [loading, setLoading] = useState(false);
  const refreshing = visit.refresh && loading;
  const show = useCallback(
    (index: number, refresh = false, selected?: string) => {
      setVisit((prev) => ({
        index,
        refresh,
        selected,
        revision: prev.revision + 1,
      }));
    },
    [],
  );
  function choose(index: number) {
    history.replaceState(null, "", `#${stores[index].id}`);
    if (index !== active) show(index);
  }
  useEffect(() => {
    let current = true;
    const lastDay = date.format(new Date());
    const hash = () => show(selectedIndex(location.hash));
    const resume = async () => {
      if (document.hidden) return;
      if (
        matchMedia("(display-mode: standalone)").matches &&
        !(await authorized()) &&
        current &&
        !document.hidden
      )
        return location.reload();
      if (current && date.format(new Date()) !== lastDay) show(visit.index);
    };
    window.addEventListener("hashchange", hash);
    document.addEventListener("visibilitychange", resume);
    return () => {
      current = false;
      window.removeEventListener("hashchange", hash);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [visit, show]);
  return (
    <div className="today">
      {store.id !== "sundrug" && (
        <button
          type="button"
          id="refresh"
          aria-label="更新"
          title="更新"
          aria-busy={refreshing}
          disabled={loading}
          onClick={() => show(active, true, periodRef.current?.value)}
        >
          {refreshing ? (
            <span className="spinner" aria-hidden="true" />
          ) : (
            <svg aria-hidden="true" viewBox="0 0 24 24">
              <path d="M21 4v6h-6M21 10a9 9 0 1 0-.6 6" />
            </svg>
          )}
        </button>
      )}
      <div className="store-picker">
        <label htmlFor="store">店舗</label>
        <select
          id="store"
          value={store.id}
          onChange={(e) => choose(e.currentTarget.selectedIndex)}
        >
          {stores.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
              {id === "sundrug" && "（公式）"}
            </option>
          ))}
        </select>
      </div>
      <LoadingContext value={setLoading}>
        <Shop
          key={visit.revision}
          visit={visit}
          periodRef={periodRef}
          onPeriod={(value) => show(active, false, value)}
        />
      </LoadingContext>
    </div>
  );
}
