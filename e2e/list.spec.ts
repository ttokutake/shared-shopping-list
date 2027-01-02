import { expect, test } from "@playwright/test";

import { account, start } from "./accounts.ts";

test("first visit requires a name, rename and account switching", async ({
  page,
}, info) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  const field = page.getByLabel("表示名（24文字まで）");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveAccessibleName("表示名の登録");
  await expect(field).toBeFocused();
  await expect(page.locator("#cancel")).toBeHidden();
  await page.keyboard.press("Shift+Tab");
  await expect(page.locator("#save")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(field).toBeFocused();
  await field.fill("入力中");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  const refreshed = page.waitForResponse("**/api/list");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect((await refreshed).status()).toBe(200);
  await expect(field).toHaveValue("入力中");
  const resume = async (user: string) => {
    const visibility = (hidden: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(document, "hidden", {
          value,
          configurable: true,
        });
        document.dispatchEvent(new Event("visibilitychange"));
      }, hidden);
    await visibility(true);
    await expect(dialog).toBeHidden();
    await expect(field).toHaveValue("");
    await page.setExtraHTTPHeaders({ "x-test-user": user });
    const response = page.waitForResponse("**/api/list");
    await visibility(false);
    expect((await response).status()).toBe(200);
    await expect(field).toBeFocused();
  };
  const calls: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/")) calls.push(`${r.method()} ${path}`);
  });
  await resume("b");
  await expect(field).toHaveValue("");
  await field.fill("別の人");
  await resume("a");
  await expect(field).toHaveValue("");
  await expect(page.locator("#add")).toBeHidden();
  await page.screenshot({ path: info.outputPath("register.png") });
  await field.fill("あおい");
  await resume("a");
  await expect(field).toHaveValue("あおい");
  const online = page.waitForResponse("**/api/list");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  expect((await online).status()).toBe(200);
  await expect(field).toHaveValue("あおい");
  await page.getByRole("button", { name: "登録" }).click();
  const edit = page.getByRole("button", { name: "名前変更" });
  await expect(edit).toBeVisible();
  expect(calls).toEqual([...Array(4).fill("GET /api/list")]);
  await page.locator("#name").fill("牛乳");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.locator("li")).toContainText("あおい");
  await edit.click();
  await expect(dialog).toHaveAccessibleName("名前変更");
  await page.locator("#name").evaluate((el) => el.focus());
  await expect(field).toBeFocused();
  await page.screenshot({ path: info.outputPath("rename-dialog.png") });
  await field.fill("下書き");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(edit).toBeFocused();
  await edit.click();
  await expect(field).toHaveValue("あおい");
  await page.keyboard.press("Tab");
  await expect(page.locator("#cancel")).toBeFocused();
  await page.locator("#cancel").click();
  await expect(edit).toBeFocused();
  await edit.click();
  await field.fill("test@example.invalid");
  await page.locator("#save").click();
  await expect(page.getByRole("alert")).toHaveText("表示名を確認してください");
  await field.fill("冬空");
  await page.setViewportSize({ width: 320, height: 320 });
  await page.locator("#save").click();
  await expect(page.locator("li")).toContainText("あおい");
  await page.reload();
  await expect(edit).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath("renamed.png") });
  await page.locator("#name").fill("未送信の下書き");
  await edit.click();
  await expect(field).toHaveValue("冬空");
  await field.fill("別の下書き");
  await page.setExtraHTTPHeaders({ "x-test-user": "b" });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(dialog).toHaveAccessibleName("表示名の登録");
  await expect(field).toHaveValue("");
  await field.fill("はる");
  await page.locator("#save").click();
  await edit.click();
  await expect(field).toHaveValue("はる");
  await page.locator("#cancel").click();
  await expect(dialog).toBeHidden();
  await expect(field).toHaveValue("");
  await expect(page.locator("#name")).toHaveValue("");
  await expect(page.locator("li")).toContainText("あおい");
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.reload();
  await expect(edit).toBeVisible();
  await page.locator("#name").fill("チーズ");
  await page.locator("#add button[type=submit]").click();
  await expect(page.locator("li").last()).toContainText("冬空");
  await expect(page.locator("li").first()).toContainText("あおい");
  expect(calls.some((c) => c.includes("/api/profile"))).toBe(false);
  const storage = await page.evaluate(() => JSON.stringify(localStorage));
  expect(storage).not.toMatch(/牛乳|チーズ|example.invalid|00000000-0000|uid:/);
  await page.locator("li .remove").last().click();
  await page.getByRole("dialog").getByRole("button", { name: "削除" }).click();
  await expect(page.locator("li")).toHaveCount(1);
  await page.locator("li .remove").click();
  await page.getByRole("dialog").getByRole("button", { name: "削除" }).click();
  await expect(page.locator("li")).toHaveCount(0);
});

test("long names stay out of the header, sync across tabs and stay local to the browser", async ({
  page,
  browser,
  baseURL,
}, info) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page);
  const edit = page.locator("#edit-name");
  const field = page.locator("#display");
  const name = "とても長い表示名".repeat(3);
  await edit.click();
  await field.fill(name);
  await page.locator("#save").click();
  await expect(page.locator("header")).not.toContainText(name);
  for (const width of [320, 390]) {
    await page.setViewportSize({ width, height: 640 });
    const heading = await page.locator("h1").boundingBox();
    const button = await edit.boundingBox();
    if (!heading || !button) throw Error("Missing header");
    expect(button.x).toBeGreaterThan(heading.x + heading.width);
    expect(button.x + button.width).toBeLessThanOrEqual(width - 16);
    const paneTop = await page
      .locator("main")
      .evaluate((el) => el.getBoundingClientRect().top);
    expect(button.y - paneTop).toBeGreaterThanOrEqual(6);
    expect(button.y - paneTop).toBeLessThanOrEqual(8);
    expect(button.y).toBeLessThanOrEqual(heading.y);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.width).toBeGreaterThanOrEqual(44);
    await page.screenshot({ path: info.outputPath(`long-${width}.png`) });
  }
  await edit.click();
  await expect(field).toHaveValue(name);
  const second = await page.context().newPage();
  await second.setExtraHTTPHeaders({ "x-test-user": "a" });
  await second.goto("/");
  await second.locator("#edit-name").click();
  await expect(second.locator("#display")).toHaveValue(name);
  await second.locator("#display").fill("夏空");
  await second.locator("#save").click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await edit.click();
  await expect(field).toHaveValue("夏空");
  await page.locator("#cancel").click();
  const other = await browser.newPage({
    baseURL,
    extraHTTPHeaders: { "x-test-user": "a" },
  });
  await other.goto("/");
  await expect(other.locator("#display")).toBeVisible();
  await expect(other.locator("#display")).toHaveValue("");
  await other.close();
  await second.close();
  await page.reload();
  await edit.click();
  await expect(field).toHaveValue("夏空");
  await page.locator("#cancel").click();
});

test("storage failures keep the local draft and never send names", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Denied", "SecurityError");
    };
  });
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.url());
  });
  await page.goto("/");
  await page.locator("#display").fill("あおい");
  await page.locator("#save").click();
  await expect(page.getByRole("alert")).toContainText("保存");
  await expect(page.locator("#display")).toHaveValue("あおい");
  await expect(page.locator("#add")).toBeHidden();
  expect(posts).toEqual([]);
});

test("all routes reject missing, wrong audience and forged identity", async ({
  request,
}) => {
  const html = await (
    await request.get("/", { headers: { "x-test-user": "a" } })
  ).text();
  const assets = Array.from(html.matchAll(/"(\/assets\/[^"]+)"/g), (m) => m[1]);
  expect(assets.length).toBeGreaterThanOrEqual(2);
  for (const path of ["/", ...assets, "/api/list", "/api/profile"]) {
    for (const user of ["", "expired", "outsider"]) {
      const response = await request.get(path, {
        headers: {
          "x-test-user": user,
          "cf-access-authenticated-user-email": "a@example.invalid",
          "cf-access-jwt-assertion": "forged",
        },
      });
      expect(response.status()).toBe(403);
      expect(response.headers()["cache-control"]).toContain("no-store");
    }
  }
  expect(
    (
      await request.post("/api/list", {
        headers: { "x-test-user": "a", origin: "https://example.invalid" },
        data: {},
      })
    ).status(),
  ).toBe(403);
});
test("two screens, lost response, purchase, undo and delete", async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(60000);
  const open = async (user: string, width: number) => {
    const page = await browser.newPage({
      baseURL,
      viewport: { width, height: 844 },
      isMobile: width < 600,
      hasTouch: width < 600,
      locale: "ja-JP",
      extraHTTPHeaders: { "x-test-user": user },
    });
    await start(page, user);
    await expect(page.locator("#name")).toBeEnabled();
    return page;
  };
  const a = await open("a", 390);
  const b = await open("b", 1280);
  await expect(a.getByLabel("いつまでに")).toHaveValue("");
  await expect(a.getByText("いつでもOK", { exact: true })).toBeVisible();
  await a.route("**/api/list", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await a.fill("#name", "牛乳");
  await expect(a.locator("#add textarea, #attach")).toHaveCount(0);
  const submission = a.waitForRequest(
    (r) => r.url().endsWith("/api/list") && r.method() === "POST",
  );
  await a.screenshot({ path: info.outputPath("compose.png") });
  await a.setViewportSize({ width: 320, height: 280 });
  await a.getByRole("button", { name: "追加", exact: true }).tap();
  await expect(a.getByText("再試行")).toBeInViewport({ ratio: 1 });
  await expect(a.getByLabel("品名")).toHaveValue("牛乳");
  const payload = (await submission).postDataJSON();
  expect(payload).toMatchObject({ name: "牛乳", due: null });
  expect(payload).not.toHaveProperty("message");
  await expect(a.getByLabel("品名")).toBeDisabled();
  await a.setViewportSize({ width: 390, height: 844 });
  await a.unroute("**/api/list");
  await a.getByText("再試行").click();
  await expect(a.locator("li")).toHaveCount(1);
  await expect(b.getByText("あおい")).toBeVisible({ timeout: 24000 });
  await expect(b.locator("li")).toContainText("いつでもOK");
  await expect(b.locator(".note")).toBeHidden();
  await b.fill("#name", "りんご");
  const due = b.getByLabel("いつまでに");
  await due.fill(await due.evaluate((input: HTMLInputElement) => input.min));
  await b.getByRole("button", { name: "追加", exact: true }).click();
  await expect(b.locator("li").getByText("はる")).toBeVisible();
  await expect(due).toHaveValue("");
  await expect(due).toHaveAccessibleDescription("いつでもOK");
  await expect(b.locator("li").first()).toContainText("今日まで");
  await b
    .locator("li")
    .filter({ hasText: "牛乳" })
    .getByText("買ったよ")
    .click();
  await expect(b.locator(".done li")).toContainText("牛乳");
  await a.reload();
  await expect(a.locator(".done li")).toContainText("牛乳");
  for (const [p, label] of [
    [a, "mobile"],
    [b, "desktop"],
  ] as const) {
    const bounds = await p
      .locator("#add fieldset")
      .evaluate((el) => el.getBoundingClientRect().toJSON());
    const add = p.getByRole("button", { name: "追加", exact: true });
    await expect(add).toHaveCSS("width", "46px");
    await expect(add).toHaveCSS("height", "46px");
    await expect(add.locator("svg")).toHaveAttribute("aria-hidden", "true");
    expect(bounds.width).toBeLessThanOrEqual(700);
    const tabs = p.getByRole("tablist", { name: "Shopping Hub" });
    await expect(tabs).toBeInViewport({ ratio: 1 });
    const bar = await tabs.evaluate((el) =>
      el.getBoundingClientRect().toJSON(),
    );
    expect(bar.width).toBeLessThanOrEqual(700);
    expect(bar.top).toBeGreaterThan(bounds.bottom);
    expect(bar.bottom).toBe(844 - 6);
    await p.screenshot({ path: info.outputPath(`${label}.png`) });
  }
  await a.setViewportSize({ width: 320, height: 640 });
  expect(
    await a.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await expect(a.getByRole("form")).toBeInViewport({ ratio: 1 });
  await a.screenshot({ path: info.outputPath("narrow.png") });
  await a.getByText("取り消す").click();
  await expect(a.locator(".done")).toBeHidden();
  for (const n of [1, 0]) {
    await a.locator("li .remove").first().click();
    await a.getByRole("dialog").getByRole("button", { name: "削除" }).click();
    await expect(a.locator("li")).toHaveCount(n);
  }
  await b.reload();
  await expect(b.getByText("買うものはありません")).toBeVisible();
  await a.close();
  await b.close();
});

test("simultaneous changes, forged owner and late retries", async ({
  request,
  baseURL,
}) => {
  const a = await account(request, "a"),
    b = await account(request, "b");
  const send = async (user: string, body?: object) => {
    const headers = { "x-test-user": user, origin: String(baseURL) };
    const res = body
      ? await request.post("/api/list", {
          headers,
          data: { owner: user === "a" ? a : b, ...body },
        })
      : await request.get("/api/list", { headers });
    expect(res.status()).toBe(200);
    return res.json();
  };
  const { now } = await send("a");
  const make = (name: string, due: string) => ({
    kind: "add",
    author: "あおい",
    id: crypto.randomUUID(),
    name,
    due,
    issued: now,
  });
  const first = make("みかん", "2099-01-02"),
    second = { ...make("卵", "2099-01-01"), author: "はる" };
  for (const message of [null, 42, false, {}, [], "文".repeat(201)]) {
    const response = await request.post("/api/list", {
      headers: { "x-test-user": "a", origin: String(baseURL) },
      data: { ...first, owner: a, message },
    });
    expect(response.status()).toBe(400);
  }
  const forged = await request.post("/api/list", {
    headers: { "x-test-user": "a", origin: String(baseURL) },
    data: { ...first, owner: b },
  });
  expect(forged.status()).toBe(403);
  await Promise.all([send("a", first), send("b", second), send("b", second)]);
  expect((await send("a")).items).toMatchObject([
    { id: second.id, author: "はる" },
    { id: first.id, author: "あおい" },
  ]);
  const buy = { id: first.id, kind: "buy", version: 0 };
  await Promise.all([send("a", buy), send("b", buy)]);
  const purchased = (await send("b")).items[1];
  expect(purchased.version).toBe(1);
  expect((await send("a", buy)).items[1].bought).toBe(purchased.bought);
  await send("b", { id: first.id, kind: "undo", version: 1 });
  expect((await send("a", buy)).items[1]).toMatchObject({
    version: 2,
    bought: null,
  });
  await Promise.all([
    send("b", { id: first.id, kind: "delete", version: 2 }),
    send("a", { id: second.id, kind: "delete", version: 0 }),
  ]);
  expect((await send("a", first)).items).toEqual([]);
});

test("screen follows server time, stops in background and rechecks Access", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.clock.install();
  let reads = 0;
  await page.route("**/api/list", async (route) => {
    reads++;
    if (reads > 1) return route.fulfill({ status: 403 });
    const now = Date.parse("2026-12-03T14:59:58.000Z");
    await route.fulfill({
      json: {
        now,
        owner: "synthetic",
        items: [
          {
            id: "overdue",
            version: 0,
            due: "2026-12-02",
            author: "はる",
            bought: null,
            name: "パン",
          },
          {
            id: "a",
            version: 1,
            due: "2026-12-03",
            author: "はる",
            bought: now - 7 * 86400000 + 1500,
            name: "卵",
          },
          {
            id: "b",
            version: 0,
            due: "2026-12-04",
            author: "はる",
            bought: null,
            name: "牛乳",
          },
        ],
      },
    });
  });
  await start(page);
  await expect(page.locator(".done li")).toHaveCount(1);
  await expect(page.getByText("明日まで")).toBeVisible();
  await expect(page.locator('time[datetime="2026-12-02"]')).toHaveCSS(
    "color",
    "rgb(170, 67, 29)",
  );
  await page.clock.fastForward(2200);
  await expect(page.locator(".done li")).toHaveCount(0);
  await expect(page.getByText("今日まで")).toBeVisible();
  await expect(page.locator("#due")).toHaveValue("");
  await expect(page.locator("#due")).toHaveAttribute("min", "2026-12-04");
  const visibility = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await visibility(true);
  await page.clock.fastForward(65000);
  expect(reads).toBe(1);
  await expect(page.locator("li")).toHaveCount(0);
  await visibility(false);
  await expect(page.getByText("再ログイン")).toBeVisible();
  await expect(page.locator("#name")).toBeDisabled();
  expect(reads).toBe(2);
});

test("choose and clear a date, then add without a deadline", async ({
  page,
}, info) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page);
  const picker = page.getByLabel("いつまでに");
  const clear = page.getByRole("button", {
    name: "期限を「いつでもOK」に戻す",
  });
  await expect(picker).toBeEnabled();
  await expect(picker).toHaveAttribute("type", "date");
  await expect(picker).toHaveValue("");
  await expect(picker).toHaveAccessibleDescription("いつでもOK");
  await expect(clear).toBeHidden();
  await page.getByLabel("品名").fill("パン");
  await picker.fill("2099-12-31");
  await picker.blur();
  await expect(clear).toBeVisible();
  await expect(page.locator("#date-value")).toHaveText("2099/12/31");
  await expect(picker).toHaveAccessibleDescription("2099/12/31");
  await page.screenshot({ path: info.outputPath("selected.png") });
  await clear.click();
  await expect(picker).toHaveValue("");
  await expect(picker).toHaveAccessibleDescription("いつでもOK");
  await expect(page.getByText("いつでもOK", { exact: true })).toBeVisible();
  await expect(clear).toBeHidden();
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.locator("li")).toContainText("いつでもOK");
  await page.reload();
  await expect(page.locator("li")).toContainText("いつでもOK");
  await page.locator("li .remove").click();
  await page.getByRole("dialog").getByRole("button", { name: "削除" }).click();
  await expect(page.locator("li")).toHaveCount(0);
});

test("bottom form stays reachable when scrolling, focusing and resizing", async ({
  browser,
  request,
  baseURL,
}, info) => {
  const page = await browser.newPage({
    baseURL,
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    locale: "ja-JP",
    extraHTTPHeaders: { "x-test-user": "a" },
  });
  const owner = await account(request, "a");
  const send = async (change: object) => {
    const response = await request.post("/api/list", {
      headers: { "x-test-user": "a", origin: String(baseURL) },
      data: { ...change, owner },
    });
    expect(response.status()).toBe(200);
  };
  const items =
    "たまご 食パン りんご 白菜 牛乳 お米 玉ねぎ にんじん 塩 豆腐 バナナ ヨーグルト"
      .split(" ")
      .map((name) => ({ name, id: crypto.randomUUID() }));
  for (const item of items) {
    await send({
      kind: "add",
      ...item,
      author: "あおい",
      due: null,
      issued: Date.now(),
    });
  }
  await send({ kind: "buy", id: items[items.length - 1].id, version: 0 });
  await start(page);
  await expect(page.locator("li")).toHaveCount(items.length);
  const pane = page.getByRole("main", { name: "買い物リスト" });
  const form = page.getByRole("form").locator("fieldset");
  const name = page.getByLabel("品名");
  const add = form.getByRole("button", { name: "追加", exact: true });
  const last = page.getByRole("button", { name: "取り消す" });
  const tabs = page.getByRole("tablist", { name: "Shopping Hub" });
  const fits = async (bottom: number) => {
    await expect
      .poll(() =>
        tabs.evaluate((el) => Math.round(el.getBoundingClientRect().bottom)),
      )
      .toBe(bottom);
    const bar = await tabs.evaluate((el) =>
      el.getBoundingClientRect().toJSON(),
    );
    expect(bar.height).toBeGreaterThanOrEqual(44);
    expect(
      await form.evaluate((el) => el.getBoundingClientRect().bottom),
    ).toBeLessThan(bar.top);
    for (const field of [name, page.getByLabel("いつまでに"), add, tabs])
      await expect(field).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  };
  await fits(844 - 6);
  const spacing = await pane.evaluate((el) => {
    const header = el.querySelector("header");
    const heading = el.querySelector("section h2");
    if (!header || !heading) throw Error("Missing list heading");
    return (
      heading.getBoundingClientRect().top -
      header.getBoundingClientRect().bottom
    );
  });
  expect(spacing).toBeGreaterThanOrEqual(8);
  expect(spacing).toBeLessThanOrEqual(12);
  await last.focus();
  await expect
    .poll(() =>
      last.evaluate((el) => {
        const add = document.querySelector("#add");
        return (
          add &&
          el.getBoundingClientRect().bottom <= add.getBoundingClientRect().top
        );
      }),
    )
    .toBe(true);
  const scrollToEnd = async () => {
    await page.evaluate(() =>
      window.scrollTo(0, document.documentElement.scrollHeight),
    );
    await expect
      .poll(() => page.evaluate(() => window.scrollY))
      .toBeGreaterThan(0);
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const rows = document.querySelectorAll("li");
          const last = rows[rows.length - 1];
          const add = document.querySelector("#add");
          return (
            add &&
            last.getBoundingClientRect().bottom <=
              add.getBoundingClientRect().top
          );
        }),
      )
      .toBe(true);
  };
  await scrollToEnd();
  await expect(last).toBeInViewport({ ratio: 1 });
  await fits(844 - 6);
  await page.screenshot({ path: info.outputPath("end.png") });
  await last.click();
  await expect(last).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 568 });
  await name.fill("味噌");
  await page.setViewportSize({ width: 320, height: 280 });
  await fits(280 - 6);
  await scrollToEnd();
  await expect(pane.locator("li").last()).toBeInViewport({ ratio: 1 });
  expect(
    await form.evaluate((el) => el.getBoundingClientRect().top),
  ).toBeGreaterThanOrEqual(96);
  await expect(add).toHaveCSS("width", "46px");
  await expect(add).toHaveCSS("height", "46px");
  await expect(name).toHaveCSS("width", "256px");
  await expect(name).toBeFocused();
  await page.screenshot({ path: info.outputPath("reduced.png") });
  // レイアウトの高さを保ったまま、Safari が visual viewport だけを移動する状況を再現する。
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(844 - 6);
  await page.evaluate(() => {
    document.documentElement.style.setProperty("--bottom-inset", "34px");
    const viewport = window.visualViewport;
    if (!viewport) throw Error("Visual viewport unavailable");
    Object.defineProperties(viewport, {
      height: { value: 340 },
      offsetTop: { value: 60, configurable: true },
    });
    viewport.dispatchEvent(new Event("resize"));
    Object.defineProperty(viewport, "offsetTop", { value: 85 });
    viewport.dispatchEvent(new Event("scroll"));
  });
  await expect(name).toBeFocused();
  await expect(name).toHaveValue("味噌");
  await fits(85 + 340 - 34);
  await scrollToEnd();
  expect(
    await form.evaluate((el) => el.getBoundingClientRect().top - 85),
  ).toBeGreaterThanOrEqual(134);
  expect(
    await name.evaluate((el) => el.getBoundingClientRect().top),
  ).toBeGreaterThanOrEqual(85);
  const added = page.waitForResponse(
    (r) => r.url().endsWith("/api/list") && r.request().method() === "POST",
  );
  await add.click();
  await expect(page.getByText("味噌")).toBeVisible();
  const snapshot = await (await added).json();
  await page.close();
  for (const { id, version } of snapshot.items)
    await send({ kind: "delete", id, version });
});

test("on resume, hide purchases at 168 hours and keep newer purchases", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  let now = Date.parse("2026-12-10T01:00:00Z");
  const initial = now;
  await page.route("**/api/list", (route) =>
    route.fulfill({
      json: {
        now,
        owner: "synthetic",
        items: [7, 2].map((days) => ({
          name: days === 7 ? "米" : "パン",
          id: String(days),
          version: 1,
          bought: initial - days * 86400000 + 60000,
          author: "はる",
          due: null,
        })),
      },
    }),
  );
  await start(page);
  await expect(page.locator(".done li")).toHaveCount(2);
  const setHidden = (hidden: boolean) =>
    page.evaluate((value) => {
      Object.defineProperty(document, "hidden", { value, configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
    }, hidden);
  await setHidden(true);
  now += 60000;
  await setHidden(false);
  await expect(page.locator(".done li")).toHaveCount(1);
  await expect(page.locator(".done li")).toContainText("パン");
});

test("old tab retries keep the original plain-text message across purchase, undo and reload", async ({
  page,
  request,
  baseURL,
}, info) => {
  const value = `特売なら2本\n<img src=x onerror=alert(1)>${"a".repeat(160)}`;
  const data = {
    owner: await account(request, "b"),
    author: "はる",
    kind: "add",
    name: "牛乳",
    message: value,
    due: null,
    id: crypto.randomUUID(),
    issued: Date.now(),
  };
  const headers = { "x-test-user": "b", origin: String(baseURL) };
  for (const attempt of [data, { ...data, message: "" }]) {
    const response = await request.post("/api/list", {
      headers,
      data: attempt,
    });
    expect(response.status()).toBe(200);
    expect((await response.json()).items).toMatchObject([
      { id: data.id, message: value, due: null },
    ]);
  }
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await start(page);
  await expect(page.locator("#add textarea, #attach")).toHaveCount(0);
  await expect(page.locator(".note")).toHaveText(value);
  await expect(page.locator("li img")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("previous-message.png") });
  await page.getByText("買ったよ").click();
  await expect(page.locator(".done .note")).toHaveText(value);
  await page.reload();
  await expect(page.locator(".done .note")).toHaveText(value);
  await page.getByText("取り消す").click();
  await expect(page.locator(".done")).toBeHidden();
  await expect(page.locator(".note")).toHaveText(value);
  expect(
    await page
      .locator("main")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.locator("li .remove").click();
  await page.getByRole("dialog").getByRole("button", { name: "削除" }).click();
  await expect(page.locator("li")).toHaveCount(0);
});

test("resume events share in-flight requests and a push still refreshes after a write", async ({
  page,
  request,
  baseURL,
}) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await start(page);
  const owner = await account(request, "b");
  const calls: string[] = [];
  page.on("request", (r) => {
    if (r.url().endsWith("/api/list")) calls.push(r.method());
  });
  await page.route(
    "**/api/list",
    async (route) => {
      const response = await route.fetch();
      await page.evaluate(() => {
        window.dispatchEvent(
          new PageTransitionEvent("pageshow", { persisted: true }),
        );
        window.dispatchEvent(new Event("online"));
      });
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.evaluate(() => {
    window.dispatchEvent(new Event("pagehide"));
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("#name")).toBeEnabled();
  expect(calls).toEqual(["GET"]);
  // 追加の確定後、応答が届く前に相手が購入する。
  await page.route(
    "**/api/list",
    async (route) => {
      const response = await route.fetch();
      const { id } = route.request().postDataJSON();
      const buy = await request.post("/api/list", {
        headers: { "x-test-user": "b", origin: String(baseURL) },
        data: { kind: "buy", id, version: 0, owner },
      });
      expect(buy.status()).toBe(200);
      await page.evaluate(() => {
        for (let i = 0; i < 2; i++)
          navigator.serviceWorker.dispatchEvent(
            new MessageEvent("message", {
              origin: location.origin,
              data: "list-changed",
            }),
          );
        window.dispatchEvent(new Event("online"));
      });
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  await page.locator("#name").fill("にんじん");
  await page.locator("#add button[type=submit]").click();
  await expect(page.locator(".done li")).toContainText("にんじん", {
    timeout: 3000,
  });
  expect(calls).toEqual(["GET", "POST", "GET"]);
  await page.locator("li .remove").click();
  await page.locator("#confirm-delete").click();
  await expect(page.locator("li")).toHaveCount(0);
});

test("an online hint recovers a broken read once and preserves the registration draft", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.goto("/");
  const display = page.locator("#display");
  await display.fill("入力中");
  const online = () =>
    page.evaluate(() => window.dispatchEvent(new Event("online")));
  let reads = 0;
  await page.route("**/api/list", async (route) => {
    reads++;
    if (reads === 2 || reads > 4) return route.continue();
    await online();
    await online();
    await route.abort();
  });
  const success = page.waitForResponse("**/api/list", { timeout: 3000 });
  await online();
  expect((await success).status()).toBe(200);
  await expect(display).toHaveValue("入力中");
  expect(reads).toBe(2);
  await online();
  await expect(page.getByText("再試行")).toBeVisible();
  expect(reads).toBe(4);
});

test("online during an HTTP error or an interrupted write never replays it", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await start(page);
  const online = () =>
    page.evaluate(() => window.dispatchEvent(new Event("online")));
  const calls: string[] = [];
  await page.route("**/api/list", async (route) => {
    calls.push(route.request().method());
    if (calls.length > 1) return route.continue();
    await online();
    await route.fulfill({ status: 503 });
  });
  await online();
  await page.getByText("再試行").click();
  await expect(page.locator("#name")).toBeEnabled();
  expect(calls).toEqual(["GET", "GET"]);
  await page.route(
    "**/api/list",
    async (route) => {
      calls.push(route.request().method());
      await online();
      await route.abort();
    },
    { times: 1 },
  );
  await page.locator("#name").fill("下書き");
  await page.locator("#add button[type=submit]").click();
  await expect(page.getByText("再試行")).toBeVisible();
  await online();
  await expect(page.locator("#name")).toHaveValue("下書き");
  expect(calls).toEqual(["GET", "GET", "POST"]);
});
