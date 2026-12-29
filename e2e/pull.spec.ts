import { expect, type Page, test } from "@playwright/test";
import { start } from "./accounts.ts";

test.use({
  hasTouch: true,
  isMobile: true,
  extraHTTPHeaders: { "x-test-user": "a" },
});

// WebKit does not expose a constructible Touch on every platform.
async function drag(
  page: Page,
  {
    target = "main",
    dx = 0,
    dy = 90,
    multi = false,
    cancel = false,
    retract = false,
  } = {},
) {
  return page.locator(target).evaluate(
    (node, { dx, dy, multi, cancel, retract }) => {
      const fire = (type: string, x: number, y: number, fingers = 1) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperty(event, "touches", {
          value: Array.from({ length: fingers }, (_, identifier) => ({
            identifier,
            clientX: x,
            clientY: y,
          })),
        });
        return node.dispatchEvent(event);
      };
      fire("touchstart", 40, 85);
      const unclaimed = fire("touchmove", 40 + dx, 85 + dy);
      if (multi) fire("touchstart", 40, 130, 2);
      if (retract) fire("touchmove", 40, 100);
      fire(cancel ? "touchcancel" : "touchend", 40 + dx, 85 + dy, 0);
      return unclaimed;
    },
    { dx, dy, multi, cancel, retract },
  );
}

for (const width of [320, 390]) {
  test(`pull loads a new application and one list at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
    // Simulate an older bundle at first load. Only a new document executes the new one.
    await page.route(
      "**/assets/*.js",
      async (route) => {
        const response = await route.fetch();
        expect(response.headers()["cache-control"]).toBe("private, no-store");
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
    const documentLoad = page.waitForResponse((res) =>
      res.request().isNavigationRequest(),
    );
    const list = page.waitForResponse("**/api/list");
    await drag(page);
    expect((await documentLoad).headers()["cache-control"]).toBe(
      "private, no-store",
    );
    expect((await list).status()).toBe(200);
    await expect(page).toHaveTitle("共有買い物リスト");
    await expect(page.locator("#viewer")).toHaveText("あおい");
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

test("pull ignores scroll, controls, interrupted gestures, offline and drafts", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.isNavigationRequest() || req.url().endsWith("/api/list"))
      calls.push(req.method());
  });
  expect(await drag(page, { dy: -60 })).toBe(true);
  expect(await drag(page, { dx: 120 })).toBe(true);
  for (const options of [
    { dy: 35 },
    { multi: true },
    { cancel: true },
    { retract: true },
    { target: "#edit-name" },
    { target: "#add" },
  ])
    await drag(page, options);
  await page.locator("main").evaluate((el) => {
    el.style.paddingBottom = "1200px";
    el.scrollTop = 60;
    if (!el.scrollTop) throw Error("not scrolled");
  });
  expect(await drag(page)).toBe(true);
  await page.locator("main").evaluate((el) => {
    el.scrollTop = 0;
    el.style.paddingBottom = "";
  });
  await page.locator("#edit-name").click();
  await page.locator("#display").fill("編集中");
  expect(await drag(page)).toBe(true);
  await expect(page.locator("#display")).toHaveValue("編集中");
  await page.locator("#cancel").click();
  await page.evaluate(() =>
    Object.defineProperty(navigator, "onLine", {
      value: false,
      configurable: true,
    }),
  );
  await drag(page);
  await expect(page.locator("#pull")).toHaveText("オフラインです");
  await page.evaluate(() => Reflect.deleteProperty(navigator, "onLine"));
  const title = page.locator("#name");
  await title.fill("牛乳");
  expect(await drag(page)).toBe(true);
  await title.blur();
  await drag(page);
  await expect(title).toHaveValue("牛乳");
  await expect(page.locator("#pull")).toContainText("入力中");
  await title.fill("");
  await page.locator("#due").fill("2099-11-03");
  await page.locator("#due").blur();
  await drag(page);
  await expect(page.locator("#due")).toHaveValue("2099-11-03");
  expect(calls).toEqual([]);
});

for (const source of ["poll", "push"]) {
  test(`no reload or duplicate request during a ${source} refresh`, async ({
    page,
  }) => {
    await page.clock.install();
    await start(page);
    const calls: string[] = [];
    page.on("request", (req) => {
      if (req.isNavigationRequest() || req.url().endsWith("/api/list"))
        calls.push(req.method());
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route("**/api/list", async (route) => {
      await gate;
      await route.continue();
    });
    const request = page.waitForRequest("**/api/list");
    if (source === "poll") await page.clock.fastForward(11000);
    else
      await page.evaluate(() =>
        navigator.serviceWorker.dispatchEvent(
          new MessageEvent("message", {
            origin: location.origin,
            data: "list-changed",
          }),
        ),
      );
    await request;
    expect(await drag(page)).toBe(true);
    expect(await drag(page)).toBe(true);
    const done = page.waitForResponse("**/api/list");
    release();
    expect((await done).status()).toBe(200);
    expect(calls).toEqual(["GET"]);
  });
}
