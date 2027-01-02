import { sources, sundrugPage } from "../../src/flyers/official.ts";
import { period } from "./listings.ts";

// この固定パスへの自動取得だけを判定する。許可の例外で禁止を上書きしない。
export function checkRobots(text: string) {
  const path = new URL(sources.sundrug).pathname;
  let applicable = false;
  let grouped = false;
  let seen = false;
  for (const line of text.split(/[\r\n]/)) {
    const field = /^\s*([\w-]+)\s*:\s*([^#]*)/.exec(line);
    if (!field) continue;
    const name = field[1].toLowerCase();
    const value = field[2].trim();
    if (name === "user-agent") {
      seen = true;
      applicable =
        (grouped && applicable) ||
        value === "*" ||
        value.toLowerCase() === "shoppinghub";
      grouped = true;
      continue;
    }
    grouped = false;
    if (!applicable || name !== "disallow" || !value) continue;
    const exact = value.endsWith("$");
    const parts = decodeURIComponent(exact ? value.slice(0, -1) : value).split(
      "*",
    );
    if (!path.startsWith(parts[0])) continue;
    let rest = path.slice(parts[0].length);
    const tail = exact && parts.length > 1 ? parts.pop() : undefined;
    if (
      parts.slice(1).some((part) => {
        const position = rest.indexOf(part);
        if (position < 0) return true;
        rest = rest.slice(position + part.length);
        return false;
      })
    )
      continue;
    if (!exact || (tail === undefined ? !rest : rest.endsWith(tail)))
      throw Error("Disallowed");
  }
  if (!seen) throw Error("Unknown robots policy");
}

// 公式の掲載順で最初の有効な号を選ぶ。画像の URL は生成せず、実際のリンクだけを使う。
export function sundrug(html: string, now: Date) {
  const source = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const shop = source.indexOf("浦和店");
  const nearby = source.indexOf("最寄り駅", shop);
  const offset = nearby < 0 ? shop : nearby;
  const heading = />\s*チラシ\s*</.exec(source.slice(offset));
  if (!heading) throw Error("Unknown section");
  const start = offset + heading.index + heading[0].length - 1;
  const end = source.indexOf("お知らせ", start);
  if (shop < 0 || end < start) throw Error("Unknown store page");
  const section = source.slice(start, end);
  const images = new Set<string>();
  let selected = "";
  let label = "";
  let previous = 0;
  let dated = false;
  for (const match of section.matchAll(/<a\s[^<>]*>/gi)) {
    const text = section
      .slice(previous, match.index)
      .replace(/<[^<>]*>/g, "")
      .trim();
    previous = match.index + match[0].length;
    const url = /\shref\s*=\s*["']([^"']+)["']/i.exec(match[0])?.[1];
    if (!url) continue;
    const page = sundrugPage(url);
    if (!page || (selected && selected !== page.issue)) continue;
    dated = true;
    if (+now < page.startsAt || +now >= page.endsAt) continue;
    const dates = period(text, now);
    if (dates?.label !== page.label) throw Error("Inconsistent dates");
    selected = page.issue;
    label = page.label;
    images.add(url);
    if (images.size === 2) break;
  }
  if (
    !dated &&
    (/<a\s/i.test(section) || section.replace(/<[^<>]*>/g, "").trim())
  ) {
    // 有効なリンクがない場合も、形式変更や取得失敗を「掲載なし」と断定しない。
    throw Error("No verified issue");
  }
  return { period: label, images: [...images] };
}
