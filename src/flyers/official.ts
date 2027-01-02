export const sources = {
  yaoko: "https://yap-pd.yaoko-net.com/app/flyer/1188/",
  yokado: "https://promo.hatobase.jp/flyers/00502/new",
  fuji: "https://urawa-corso.com/shop/index.jsp?bf=1&fmt=6&shopid=90100",
  inageya: "https://stores.inageya.co.jp/store/?s=035",
  sundrug: "https://sundrug-online.com/blogs/search-store/471/",
  garden: "https://www.mirainochirashi.net/shellgarden/top?sid=264528",
} as const;

export const gardenPrint =
  "https://www.mirainochirashi.net/shellgarden/pdf/top?sid=264528";

// 店舗リンクは手動確認済み。配信元から一覧を収集しない。
const themes = [
  { title: "今月のイチバン", id: 74, start: "2026-12-01", end: "2026-12-31" },
  {
    title: "バイヤーズセレクション",
    id: 75,
    start: "2026-12-03",
    end: "2027-01-02",
  },
];
export function gardenThemes(now: Date) {
  const today = new Date(now.getTime() + 9 * 3600000)
    .toISOString()
    .slice(0, 10);
  const label = (date: string) =>
    date.slice(5).split("-").map(Number).join("/");
  return themes
    .filter(({ start, end }) => start <= today && today <= end)
    .map(({ title, id, start, end }) => ({
      title,
      period: `${label(start)}〜${label(end)}`,
      href: sources.garden.replace("/top?", `/theme/${id}?`),
    }));
}

export const imagePattern =
  /^https:\/\/content\.hatobase\.jp\/flyer_details\/\d+\/main_image_[A-Za-z0-9._-]+\.progressive\.jpeg$/;
export const yaokoImage =
  /^https:\/\/yap-pd\.yaoko-net\.com\/assets\/flyer\/\d+\/flyer_[A-Za-z0-9_-]+\.jpg$/;

export function verticalViewer(raw: string) {
  const url = new URL(raw);
  if (
    url.origin !== "https://inageya-web.net" ||
    url.username ||
    url.password ||
    !/^\/daily_chirashi_[a-z]\/?$/.test(url.pathname) ||
    url.hash
  )
    return false;
  return [...url.searchParams].every(
    ([key, value]) =>
      /^utm_[a-z]+$/.test(key) && /^[a-z0-9_-]{1,50}$/i.test(value),
  );
}
export const corsoPdf =
  /^https:\/\/urawa-corso\.com\/shop\/pdfimage\.jsp\?id=[1-9]\d{0,9}$/;
export const revisitMs = 30_000;
export type Listing = {
  reuseUntil?: number;
  pdf?: string;
  period: string;
  viewer?: string;
  images?: string[];
};

// 公式の浦和店で確認した JPEG の形と、ファイル名に含まれる日本時間の掲載期間を照合する。
export function sundrugPage(url: string) {
  const link =
    /^https:\/\/ct\.sundrug\.co\.jp\/sd\/store\/pdf\/471_(\d{8})_(\d{8})_\d{2}\.jpg$/.exec(
      url,
    );
  if (!link) return;
  const [, start, end] = link;
  const date = (s: string) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`;
  const first = Date.parse(date(start));
  const last = Date.parse(date(end));
  if (
    !(first <= last && last - first <= 62 * 86400000) ||
    new Date(first).toISOString().slice(0, 10) !== date(start) ||
    new Date(last).toISOString().slice(0, 10) !== date(end)
  )
    return;
  const label = (s: string) => `${Number(s.slice(4, 6))}/${Number(s.slice(6))}`;
  return {
    issue: `${start}_${end}`,
    label: `${label(start)}〜${label(end)}`,
    startsAt: first - 9 * 3600000,
    endsAt: last + 15 * 3600000,
  };
}
