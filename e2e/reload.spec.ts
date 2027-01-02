import { expect, type Route, test } from "@playwright/test";
import { start } from "./accounts.ts";

test.use({
  hasTouch: true,
  isMobile: true,
  extraHTTPHeaders: { "x-test-user": "a" },
});

test("Android 用アイコンは全面が不透明で、かごと猫と犬が直径80%の安全円に収まる", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    "/apple-touch-icon.png",
  );
  const radius = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>(
      'link[rel="manifest"]',
    );
    if (link?.crossOrigin !== "use-credentials")
      throw Error("認証付きマニフェストがありません");
    const { icons } = await (await fetch(link.href)).json();
    const image = new Image();
    image.src = icons.find(
      (icon: { purpose: string }) => icon.purpose === "maskable",
    ).src;
    await image.decode();
    const canvas = document.createElement("canvas");
    const size = image.naturalWidth;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw Error("画像を検査できません");
    ctx.drawImage(image, 0, 0);
    const { data } = ctx.getImageData(0, 0, size, size);
    let max = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] !== 255) throw Error("透過ピクセルがあります");
      if (
        data[i] === data[0] &&
        data[i + 1] === data[1] &&
        data[i + 2] === data[2]
      )
        continue;
      const x = (i / 4) % size;
      const y = Math.floor(i / 4 / size);
      max = Math.max(max, Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2));
    }
    return max / size;
  });
  expect(radius).toBeGreaterThan(0);
  expect(radius).toBeLessThanOrEqual(0.4);
});

test("一覧の読み込み中だけ同じ位置で回転し、動きを減らす設定に従う", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let script: Route | undefined;
  let list: Route | undefined;
  await page.route("**/assets/*.js", (route) => {
    script = route;
  });
  await page.route("**/api/list", (route) => {
    list = route;
  });
  await page.goto("/", { waitUntil: "commit" });
  const status = page.getByRole("status").filter({ hasText: "読み込み中…" });
  const ring = status.locator(".spinner");
  await expect(ring).toHaveAttribute("aria-hidden", "true");
  await expect(ring).toHaveCSS("width", "16px");
  await expect(ring).toHaveCSS("animation-name", "spin");
  const position = () =>
    ring.evaluate((el: HTMLElement) => [el.offsetLeft, el.offsetTop]);
  const initial = await position();
  await page.setViewportSize({ width: 568, height: 320 });
  const landscape = await position();
  await expect.poll(() => !!script).toBe(true);
  await script?.continue();
  await expect(page.getByRole("main")).toBeVisible();
  await expect(ring).toBeVisible();
  await expect.poll(position).toEqual(landscape);
  await page.setViewportSize({ width: 320, height: 568 });
  await expect.poll(position).toEqual(initial);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(ring).toHaveCSS("animation-name", "none");
  await expect(ring).toBeVisible();
  await expect.poll(() => !!list).toBe(true);
  await list?.continue();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.locator(".spinner")).toBeHidden();
  await page.locator("#display").fill("あおい");
  await page.getByRole("button", { name: "登録" }).click();
  await expect(page.getByText("買うものはありません")).toBeVisible();
  await expect(status).toHaveCount(0);
});

for (const width of [320, 390]) {
  test(`browser reload loads a new application and one list at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    // リリースが変わっても、同じ immutable URL で異なるバイト列を配信しない。
    const previous = "/assets/index-Previous.js";
    let current = "";
    await page.route(
      "/",
      async (route) => {
        const response = await route.fetch();
        const html = await response.text();
        current = html.match(/src="(\/assets\/index-[\w-]+\.js)"/)?.[1] ?? "";
        expect(current).toBeTruthy();
        expect(current).not.toBe(previous);
        await route.fulfill({
          response,
          body: html.replace(current, previous),
        });
      },
      { times: 1 },
    );
    await page.route(
      previous,
      async (route) => {
        const response = await route.fetch({
          url: new URL(current, route.request().url()).href,
        });
        expect(response.headers()["cache-control"]).toBe(
          "private, max-age=31536000, immutable",
        );
        await route.fulfill({
          response,
          body: `${await response.text()};document.title="旧版";`,
        });
      },
      { times: 1 },
    );
    await start(page);
    await expect(page).toHaveTitle("旧版");
    const calls: string[] = [];
    page.on("request", (req) => {
      const path = new URL(req.url()).pathname;
      if (path === "/" || path === "/api/list")
        calls.push(`${req.method()} ${path}`);
    });
    const main = page.getByRole("main");
    await expect(main).toHaveCSS("overflow-y", "visible");
    for (const element of [main, page.locator("html"), page.locator("body")]) {
      await expect(element).toHaveCSS("overscroll-behavior-y", "auto");
      await expect(element).toHaveCSS("touch-action", "auto");
    }
    // 合成ドラッグではブラウザの UI を操作できない。アプリはイベントを
    // キャンセルせずにブラウザに渡し、画面遷移も起こさない。
    expect(
      await main.evaluate((el) => {
        return ["touchstart", "touchmove", "touchend"].every((type, index) => {
          const event = new Event(type, { bubbles: true, cancelable: true });
          Object.defineProperty(event, "touches", {
            value:
              index === 2
                ? []
                : [{ clientX: 45, clientY: 50 + index * 120, identifier: 0 }],
          });
          return el.dispatchEvent(event);
        });
      }),
    ).toBe(true);
    await expect(page.locator("#pull")).toHaveCount(0);
    await expect(page).toHaveTitle("旧版");
    expect(calls).toEqual([]);
    const list = page.waitForResponse("**/api/list");
    const documentLoad = await page.reload();
    expect(documentLoad?.headers()["cache-control"]).toBe("private, no-store");
    expect((await list).status()).toBe(200);
    await expect(page.locator('script[type="module"]')).toHaveAttribute(
      "src",
      current,
    );
    await expect(page).toHaveTitle("Shopping Hub");
    await page.getByRole("button", { name: "名前変更" }).click();
    await expect(page.locator("#display")).toHaveValue("あおい");
    await page.keyboard.press("Escape");
    await expect(page.locator("#date-value")).toHaveText("いつでもOK");
    expect(
      await page.evaluate(
        () =>
          (
            performance.getEntriesByType(
              "navigation",
            )[0] as PerformanceNavigationTiming
          ).type,
      ),
    ).toBe("reload");
    expect(calls).toEqual(["GET /", "GET /api/list"]);
  });
}
