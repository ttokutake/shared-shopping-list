import { expect, test } from "@playwright/test";
import { start } from "./accounts.ts";

test.use({
  hasTouch: true,
  isMobile: true,
  extraHTTPHeaders: { "x-test-user": "a" },
});

for (const width of [320, 390]) {
  test(`browser reload loads a new application and one list at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    // Different releases never serve different bytes at the same immutable URL.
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
    // A synthetic drag cannot invoke browser chrome. It must reach the
    // browser uncancelled and must not trigger any application navigation.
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
    await expect(page).toHaveTitle("共有買い物リスト");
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
