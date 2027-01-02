import { afterEach, expect, test, vi } from "vitest";
import { serveListing as serve } from "../../server/flyers/worker";
import { sources } from "../../src/flyers/official";

const origin = "https://flyers.invalid";
const post = (extra = {}) =>
  new Request(`${origin}/listing/fuji`, {
    method: "POST",
    headers: {
      Origin: origin,
      Referer: `${origin}/`,
      "Sec-Fetch-Site": "same-origin",
      "Sec-Fetch-Dest": "empty",
      "X-Flyer-View": "fuji",
      ...extra,
    },
  });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("同一オリジンの制限を維持する", async () => {
  vi.stubGlobal("fetch", vi.fn());
  for (const req of [
    new Request("http://flyers.invalid/"),
    new Request(`${origin}/listing/fuji`),
    new Request(`${origin}/listing/sundrug`),
    new Request(`${origin}/listing/sundrug?url=x`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    }),
    new Request(`${origin}/listing/unknown`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    }),
    post({ Origin: "https://other.invalid" }),
    post({ "Sec-Fetch-Site": "cross-site" }),
    post({ Referer: "" }),
    post({ "X-Flyer-View": "" }),
    post({ "Transfer-Encoding": "chunked" }),
    post({ "Content-Length": "1" }),
    new Request(post(), { body: "x" }),
    new Request(post({ "Content-Length": "0" }), { body: "x" }),
    new Request(`${origin}/listing/fuji?url=x`, {
      method: "POST",
      headers: post().headers,
    }),
  ])
    expect((await serve(req)).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

test("認証後は追加設定なしで公式の掲載情報を取得する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-21T00:00:00+09:00"));
  const viewer = "https://inageya-web.net/daily_chirashi_a/";
  const item = (url: string) =>
    `<li><a url="${url}">スマホ版</a><span class="chirashiData">12/21〜12/23</span></li>`;
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(
          `いなげや浦和ときわ店<script type="text/template">${item("https://inageya-web.net/daily_chirashi_b/")}</script >${item(viewer)}`,
          { headers: { "Content-Type": "text/html" } },
        ),
    ),
  );
  const req = new Request(`${origin}/listing/inageya`, {
    headers: { "Sec-Fetch-Site": "same-origin" },
  });
  const response = await serve(req);
  expect(fetch).toHaveBeenCalledWith(sources.inageya, expect.anything());
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ period: "12/21〜12/23", viewer });
  expect(fetch).toHaveBeenCalledTimes(1);
});

test("ヨーカドーの連日特集が転送先なら、長期掲載の別紙を取得しない", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-31T12:00:00+09:00"));
  const path = "/flyers/00502/7/99";
  const label = "12/30(水)・12/31(木)　特集";
  const image =
    "https://content.hatobase.jp/flyer_details/1/main_image_1.progressive.jpeg";
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    calls.push(url);
    if (url === sources.yokado)
      return new Response(null, { status: 307, headers: { Location: path } });
    return new Response(
      `<meta name="description" content="${label}">
      <a href="/flyers/00502/5/77">12/25〜1/3</a>
      <a href="/flyers/00502/6/88">12/28〜12/31</a>
      <a href="${path}">${label}</a>
      <img alt="イトーヨーカドー 浦和店 ${label}" src="${image}">`,
      { headers: { "Content-Type": "text/html", "Cache-Control": "no-store" } },
    );
  });
  const request = new Request(`${origin}/listing/yokado`, {
    headers: { "Sec-Fetch-Site": "same-origin" },
  });
  const result = await serve(request);
  expect(calls).toEqual([sources.yokado, new URL(path, sources.yokado).href]);
  expect(await result.json()).toEqual({
    period: "12/30〜12/31",
    images: [image],
    reuseUntil: 0,
  });
});

test("画像の掲載情報は全取得先の保存条件と次の切替時刻に従う", async () => {
  vi.useFakeTimers();
  const now = Date.parse("2026-12-21T12:00:00+09:00");
  vi.setSystemTime(now);
  const issue = {
    title: "12/21〜12/24",
    flyer_id: 10,
    viewer_url: `${sources.yaoko}10`,
    datetime_start: new Date(now - 1000),
    datetime_end: new Date(now + 86400000),
    page_count: 1,
    image: "assets/flyer/10/flyer_H_0_1.jpg",
  };
  const flyers = [issue];
  let blocked = "";
  vi.stubGlobal("fetch", async (url: string) => {
    const path = new URL(url).pathname;
    const headers = new Headers();
    if (path === blocked) headers.set("Cache-Control", "no-store");
    if (url === sources.yokado) {
      headers.set("Location", "/flyers/00502/6/88");
      return new Response(null, { status: 307, headers });
    }
    if (path.startsWith("/flyers/")) {
      headers.set("Content-Type", "text/html");
      return new Response(
        '<meta name="description" content="12/21〜12/24"><img alt="イトーヨーカドー 浦和店 12/21〜12/24" src="https://content.hatobase.jp/flyer_details/1/main_image_1.progressive.jpeg">',
        { headers },
      );
    }
    return Response.json(
      {
        data:
          path === "/api/flyers"
            ? { shop_name: "浦和パルコ店", flyers }
            : issue,
      },
      { headers },
    );
  });
  async function until(id: string) {
    const request = new Request(`${origin}/listing/${id}`, {
      headers: { "Sec-Fetch-Site": "same-origin" },
    });
    const result = await serve(request);
    expect(result.headers.get("cache-control")).toBe("private, no-store");
    return (await result.json()).reuseUntil;
  }
  expect(await until("yaoko")).toBe(now + 30000);
  for (blocked of ["/api/flyers", "/api/flyer"])
    expect(await until("yaoko")).toBe(0);
  for (blocked of ["/flyers/00502/new", "/flyers/00502/6/88"])
    expect(await until("yokado")).toBe(0);
  blocked = "";
  issue.datetime_end = new Date(now + 12000);
  expect(await until("yaoko")).toBe(now + 12000);
  flyers.unshift({ ...issue, datetime_start: new Date(now + 5000) });
  expect(await until("yaoko")).toBe(now + 5000);
  vi.setSystemTime(now + 43200000 - 1000);
  expect(await until("yokado")).toBe(now + 43200000);
});

test("認証後は追加設定なしで公式 PDF を表示し、1時間後と更新時に同じ号を再確認する", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-19T12:00:00+09:00"));
  let article = 1;
  let content = "A";
  let downloads = 0;
  let checks = 0;
  let noStore = false;
  let blocked = false;
  let pdfBlocked = false;
  let ended = false;
  let newsBlocked = false;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    if (!headers.get("User-Agent")?.startsWith("Supermarket-Flyers/"))
      return new Response(null, { status: 403 });
    const news = `https://urawa-corso.com/shop/item_news.jsp?id=${article}&shopid=90100&inc=0`;
    const pdf = "https://urawa-corso.com/shop/pdfimage.jsp?id=5";
    const date = '<p class="date">掲載日：2026-12-18</p>';
    const title = "富士ガーデンチラシ(12/19～12/24）";
    const html = { headers: { "content-type": "text/html" } };
    if (url === sources.fuji) {
      checks++;
      if (blocked) return new Response(null, { status: 403 });
      return new Response(
        `${date}<h4><a href="${news}">${title}</a></h4>`,
        html,
      );
    }
    if (url === news && newsBlocked)
      return new Response("upstream detail", {
        status: 403,
        headers: {
          "Set-Cookie": "private=example",
          "X-Flyer-Error": "upstream detail",
        },
      });
    // 言語を指定しないと、コルソが公開終了ページを HTTP 200 で返すことがある。
    if (url === news && (ended || !headers.has("Accept-Language")))
      return new Response(
        '<article><div class="out_term">この情報は公開期間が終了しています。</div></article>',
        html,
      );
    if (url === news)
      return new Response(
        `<article class="shopnewsitem cat1 main item">${date}<h4>${title}</h4><a href="${pdf}">PDF</a></article>`,
        html,
      );
    if (url !== pdf) throw Error();
    downloads++;
    if (pdfBlocked) return new Response(null, { status: 403 });
    return new Response(`%PDF-1.4\n${content}\n%%EOF`, {
      headers: {
        "content-type": "application/pdf",
        ...(noStore ? { "cache-control": "no-store" } : {}),
      },
    });
  });
  const visit = (prev?: Response, refresh = false) =>
    serve(
      post({
        "X-Flyer-Hint": prev?.headers.get("X-Flyer-Hint") ?? "",
        "X-Flyer-Version": prev?.headers.get("X-Flyer-Version") ?? "",
        "X-Flyer-Refresh": refresh ? "1" : "0",
      }),
    );
  // 本文が 0 バイトの POST でも、workerd がストリームを返すことがある。
  const empty = new Request(post({ "Content-Length": "0" }), { body: "" });
  expect(empty.body).not.toBeNull();
  const first = await serve(empty);
  expect(first.status).toBe(200);
  expect(first.headers.get("Content-Type")).toBe("application/pdf");
  expect(first.headers.get("Cache-Control")).toBe("private, no-store");
  const original = await first.text();
  const hit = await visit(first);
  expect(hit.status).toBe(204);
  expect(hit.headers.get("cache-control")).toBe("private, no-store");
  expect((await hit.arrayBuffer()).byteLength).toBe(0);
  expect([checks, downloads]).toEqual([2, 1]);
  const forced = await visit(hit, true);
  expect(forced.status).toBe(204);
  expect(downloads).toBe(2);
  vi.advanceTimersByTime(3599999);
  content = "B";
  const before = await visit(forced);
  expect(before.status).toBe(204);
  expect(downloads).toBe(2);
  vi.advanceTimersByTime(1);
  const changed = await visit(before);
  expect(downloads).toBe(3);
  expect(changed.status).toBe(200);
  const next = await changed.text();
  expect(next).toHaveLength(original.length);
  expect(next).not.toBe(original);
  article++;
  const newIssue = await visit(changed);
  expect(newIssue.status).toBe(200);
  expect(await newIssue.text()).toBe(next);
  const previousDownloads = downloads;
  newsBlocked = true;
  const rejected = await visit(newIssue);
  expect(rejected.status).toBe(503);
  expect(rejected.body).toBeNull();
  expect(rejected.headers.get("X-Flyer-Error")).toBe("news-403");
  expect(rejected.headers.has("Set-Cookie")).toBe(false);
  expect(rejected.headers.has("X-Flyer-Source")).toBe(false);
  expect(downloads).toBe(previousDownloads);
  newsBlocked = false;
  ended = true;
  const expired = await visit(newIssue);
  expect(expired.status).toBe(503);
  expect(expired.headers.get("cache-control")).toBe("private, no-store");
  expect(expired.headers.get("X-Flyer-Error")).toBe("ended");
  expect(expired.headers.has("X-Flyer-Source")).toBe(false);
  expect(downloads).toBe(previousDownloads);
  ended = false;
  noStore = true;
  const uncached = await visit(newIssue, true);
  expect(uncached.status).toBe(200);
  for (const response of [first, hit, forced, uncached])
    expect(Number(response.headers.get("X-Flyer-Ends-At"))).toBe(
      Date.parse("2026-12-25T00:00:00+09:00"),
    );
  expect(uncached.headers.has("X-Flyer-Hint")).toBe(false);
  expect(uncached.headers.has("X-Flyer-Version")).toBe(false);
  pdfBlocked = true;
  const unavailable = await visit(newIssue, true);
  expect(unavailable.status).toBe(503);
  expect(unavailable.body).toBeNull();
  expect(unavailable.headers.get("X-Flyer-Error")).toBe("pdf-403");
  expect(unavailable.headers.get("X-Flyer-Source")).toContain(
    "pdfimage.jsp?id=5",
  );
  pdfBlocked = false;
  blocked = true;
  const denied = await visit(newIssue);
  expect(denied.status).toBe(503);
  expect(denied.headers.get("X-Flyer-Error")).toBe("shop-403");
  expect(denied.headers.has("X-Flyer-Source")).toBe(false);
  blocked = false;
  vi.advanceTimersByTime(6 * 86400000);
  expect((await visit(newIssue)).status).toBe(503);
});

test("サンドラッグは公開ページの浦和店・掲載日・実リンクを照合し、Worker では紙面を取得しない", async () => {
  vi.useFakeTimers();
  const start = Date.parse("2026-12-29T00:00:00+09:00");
  const end = Date.parse("2027-01-04T00:00:00+09:00");
  const url =
    "https://ct.sundrug.co.jp/sd/store/pdf/471_20261229_20270103_01.jpg";
  const back = url.replace("01.jpg", "02.jpg");
  const entry = (href: string) =>
    `<p>12月29日(火)～01月03日(日)</p><a href="${href}"><img></a>`;
  const headers = { "Sec-Fetch-Site": "same-origin", Cookie: "test-only" };
  const visit = () =>
    serve(new Request(`${origin}/listing/sundrug`, { headers }));
  const robots = "https://sundrug-online.com/robots.txt";
  let policy =
    "User-agent: *\nDisallow: /blogs/*+*\nUser-agent: Other\nDisallow: /";
  let policyStatus = 200;
  let status = 200;
  let section = entry(url) + entry(url) + entry(back);
  const calls: string[] = [];
  vi.stubGlobal("fetch", async (target: string, init: RequestInit) => {
    calls.push(target);
    expect(init.redirect).toBe("manual");
    expect(new Headers(init.headers).has("Cookie")).toBe(false);
    if (target === robots)
      return new Response(policy, { status: policyStatus });
    if (target !== sources.sundrug) throw Error();
    return new Response(
      `<h1>浦和店</h1><h2>チラシ</h2><script>${entry(back)}</script><!--${entry(back)}-->${section}<h2>お知らせ</h2>${entry(url)}`,
      { status, headers: { "Content-Type": "text/html" } },
    );
  });
  vi.setSystemTime(start);
  const first = await visit();
  expect(calls).toEqual([robots, sources.sundrug]);
  expect(first.headers.get("Cache-Control")).toBe("private, no-store");
  expect(await first.json()).toMatchObject({
    period: "12/29〜1/3",
    images: [url, back],
  });
  vi.setSystemTime(end - 1);
  expect((await (await visit()).json()).reuseUntil).toBe(end);
  for (const time of [start - 1, end]) {
    vi.setSystemTime(time);
    expect(await (await visit()).json()).toMatchObject({
      period: "",
      images: [],
    });
  }
  vi.setSystemTime(start);
  section = "";
  expect((await (await visit()).json()).images).toEqual([]);
  for (section of [
    entry(url.replace("471_", "472_")),
    entry(url)
      .replace("<a href=", "<a title=' href=")
      .replace('jpg">', 'jpg"\' href="/other">'),
    entry(url.replace("ct.", "fake.")),
    entry(`${url}?query=1`),
    entry(url).replace("29日", "28日"),
    entry(url)
      .replace("<p>", '<p title="12月29日～01月03日">')
      .replace("29日(火)", "28日(火)"),
    entry(url.replace("20261229", "20261131")),
  ])
    expect((await visit()).status).toBe(503);
  section = entry(url);
  for (status of [206, 302, 403, 429]) expect((await visit()).status).toBe(503);
  status = 200;
  for (policy of [
    "User-agent: *\nDisallow: /",
    "User-agent: ShoppingHub\nDisallow: /blogs/*/471/$",
    "User-agent: *\nUser-agent: Other\nDisallow: /blogs/",
    "invalid",
  ]) {
    calls.length = 0;
    expect((await visit()).status).toBe(503);
    expect(calls).toEqual([robots]);
  }
  for (policyStatus of [206, 302, 403, 429, 500]) {
    calls.length = 0;
    expect((await visit()).status).toBe(503);
    expect(calls).toEqual([robots]);
  }
});
