import { expect, test } from "@playwright/test";

import { account } from "./accounts.ts";

test("first visit requires a name, rename and account switching", async ({
  page,
  request,
}, info) => {
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  const field = page.getByLabel("表示名（24文字まで）");
  await expect(field).toBeVisible();
  await expect(page.locator("#add")).toBeHidden();
  await page.screenshot({ path: info.outputPath("register.png") });
  await field.fill("あおい");
  await page.getByRole("button", { name: "登録" }).click();
  const edit = page.getByRole("button", { name: "表示名を変更" });
  await expect(edit).toContainText("あおい");
  await account(request, "b");
  await page.locator("#name").fill("牛乳");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.locator("li")).toContainText("あおい");
  await edit.click();
  await field.fill("はる");
  await page.locator("#save").click();
  await expect(page.getByRole("alert")).toHaveText("この表示名は使用中です");
  await field.fill("冬空");
  await page.setViewportSize({ width: 320, height: 320 });
  await page.locator("#save").click();
  await expect(page.locator("li")).toContainText("冬空");
  await page.reload();
  await expect(edit).toContainText("冬空");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath("renamed.png") });
  await page.locator("#name").fill("未送信の下書き");
  await page.setExtraHTTPHeaders({ "x-test-user": "b" });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(edit).toContainText("はる");
  await expect(page.locator("#name")).toHaveValue("");
  await expect(page.locator("li")).toContainText("冬空");
  page.on("dialog", (d) => d.accept());
  await page.getByLabel("削除").click();
  await expect(page.locator("li")).toHaveCount(0);
  await account(request, "a");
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
  request,
}, info) => {
  await account(request, "a");
  await account(request, "b");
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
    await page.goto("/");
    await expect(page.locator("#name")).toBeEnabled();
    return page;
  };
  const a = await open("a", 390);
  const b = await open("b", 1280);
  await expect(a.getByLabel("いつまでに")).toHaveValue("");
  await expect(a.getByText("なし", { exact: true })).toBeVisible();
  await a.route("**/api/list", async (route) => {
    if (route.request().method() === "GET") return route.continue();
    await route.fetch();
    await route.abort();
  });
  await a.fill("#name", "牛乳");
  const note = a.getByLabel("メッセージ（任意・200文字まで）");
  await a.getByRole("button", { name: "メッセージを添える" }).click();
  await expect(note).toBeFocused();
  await note.fill("特売なら2本");
  await a.screenshot({ path: info.outputPath("compose.png") });
  await a.setViewportSize({ width: 320, height: 280 });
  await a.getByRole("button", { name: "追加", exact: true }).tap();
  await expect(a.getByText("再試行")).toBeInViewport({ ratio: 1 });
  await expect(a.getByLabel("品名")).toHaveValue("牛乳");
  await expect(note).toHaveValue("特売なら2本");
  await expect(a.locator("#attach")).toHaveText("メッセージあり");
  await expect(a.getByLabel("品名")).toBeDisabled();
  await a.setViewportSize({ width: 390, height: 844 });
  await a.unroute("**/api/list");
  await a.getByText("再試行").click();
  await expect(a.locator("li")).toHaveCount(1);
  await expect(b.getByText("あおい")).toBeVisible({ timeout: 24000 });
  await expect(b.locator("li")).toContainText("期限なし");
  await expect(b.locator(".note")).toHaveText("特売なら2本");
  await expect(note).toHaveValue("");
  await expect(note).toBeHidden();
  await b.fill("#name", "りんご");
  const due = b.getByLabel("いつまでに");
  await due.fill(await due.evaluate((input: HTMLInputElement) => input.min));
  await b.getByRole("button", { name: "追加", exact: true }).click();
  await expect(b.locator("li").getByText("はる")).toBeVisible();
  await expect(due).toHaveValue("");
  await expect(b.locator("li").first()).toContainText("今日まで");
  await b
    .locator("li")
    .filter({ hasText: "牛乳" })
    .getByText("買ったよ")
    .click();
  await expect(b.locator(".done li")).toContainText("牛乳");
  await a.reload();
  await expect(a.locator(".done li")).toContainText("牛乳");
  await expect(a.locator(".done .note")).toHaveText("特売なら2本");
  for (const [p, label] of [
    [a, "mobile"],
    [b, "desktop"],
  ] as const) {
    const bounds = await p
      .locator("#add")
      .evaluate((el) => el.getBoundingClientRect().toJSON());
    const add = p.getByRole("button", { name: "追加", exact: true });
    await expect(add).toHaveCSS("width", "46px");
    await expect(add).toHaveCSS("height", "46px");
    await expect(add.locator("svg")).toHaveAttribute("aria-hidden", "true");
    expect(bounds.width).toBeLessThanOrEqual(700);
    expect(bounds.bottom).toBe(844 - 12);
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
  await expect(a.locator(".note:visible")).toHaveText("特売なら2本");
  a.on("dialog", (d) => d.accept());
  for (const n of [1, 0]) {
    await a.getByLabel("削除").first().click();
    await expect(a.locator("li")).toHaveCount(n);
  }
  await b.reload();
  await expect(b.getByText("買うものはありません")).toBeVisible();
  await a.close();
  await b.close();
});

test("simultaneous changes, forged author and late retries", async ({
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
    id: crypto.randomUUID(),
    name,
    due,
    issued: now,
  });
  const first = make("みかん", "2099-01-02"),
    second = make("卵", "2099-01-01");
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
  await Promise.all([
    send("a", { ...first, author: "偽名" }),
    send("b", second),
    send("b", second),
  ]);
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
        viewer: "あおい",
        owner: "synthetic",
        revision: 1,
        items: [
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
  await page.goto("/");
  await expect(page.locator(".done li")).toHaveCount(1);
  await expect(page.getByText("明日まで")).toBeVisible();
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
  request,
}, info) => {
  await account(request, "a");
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  const picker = page.getByLabel("いつまでに");
  const clear = page.getByRole("button", { name: "期限をなしに戻す" });
  await expect(picker).toBeEnabled();
  await expect(picker).toHaveAttribute("type", "date");
  await expect(picker).toHaveValue("");
  await expect(clear).toBeHidden();
  await page.getByLabel("品名").fill("パン");
  await picker.fill("2099-12-31");
  await picker.blur();
  await expect(clear).toBeVisible();
  await expect(page.locator("#date-value")).toHaveText("2099/12/31");
  await page.screenshot({ path: info.outputPath("selected.png") });
  await clear.click();
  await expect(picker).toHaveValue("");
  await expect(page.getByText("なし", { exact: true })).toBeVisible();
  await expect(clear).toBeHidden();
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(page.locator("li")).toContainText("期限なし");
  await page.reload();
  await expect(page.locator("li")).toContainText("期限なし");
  page.on("dialog", (dialog) => dialog.accept());
  await page.getByLabel("削除").click();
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
      due: null,
      issued: Date.now(),
    });
  }
  await send({ kind: "buy", id: items[items.length - 1].id, version: 0 });
  await page.goto("/");
  await expect(page.locator("li")).toHaveCount(items.length);
  const pane = page.getByRole("main", { name: "買い物リスト" });
  const form = page.getByRole("form");
  const name = page.getByLabel("品名");
  const add = form.getByRole("button", { name: "追加", exact: true });
  const last = page.getByRole("button", { name: "取り消す" });
  const fits = async (bottom: number) => {
    await expect
      .poll(() =>
        form.evaluate((el) => Math.round(el.getBoundingClientRect().bottom)),
      )
      .toBe(bottom);
    for (const field of [name, page.getByLabel("いつまでに"), add])
      await expect(field).toBeInViewport({ ratio: 1 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  };
  await fits(844 - 12);
  await pane.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(last).toBeInViewport({ ratio: 1 });
  await fits(844 - 12);
  await page.screenshot({ path: info.outputPath("end.png") });
  await last.click();
  await expect(last).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 568 });
  await name.fill("味噌");
  await page.setViewportSize({ width: 320, height: 280 });
  await fits(280 - 12);
  await expect(add).toHaveCSS("width", "46px");
  await expect(add).toHaveCSS("height", "46px");
  await expect(name).toHaveCSS("width", "256px");
  await expect(name).toBeFocused();
  await page.screenshot({ path: info.outputPath("reduced.png") });
  // Simulate Safari panning only the visual viewport while the layout remains tall.
  await page.setViewportSize({ width: 390, height: 844 });
  await fits(844 - 12);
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
  await fits(85 + 340 - 34);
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
  const start = now;
  await page.route("**/api/list", (route) =>
    route.fulfill({
      json: {
        now,
        viewer: "あおい",
        owner: "synthetic",
        revision: 1,
        items: [7, 2].map((days) => ({
          name: days === 7 ? "米" : "パン",
          id: String(days),
          version: 1,
          bought: start - days * 86400000 + 60000,
          author: "はる",
          due: null,
        })),
      },
    }),
  );
  await page.goto("/");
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

test("optional message preserves plain text and fits narrow screens", async ({
  page,
  request,
}, info) => {
  await account(request, "a");
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto("/");
  await page.getByLabel("品名").fill("牛乳");
  await page.locator("#attach").click();
  const message = page.locator("#note");
  await expect(message).toHaveAttribute("maxlength", "200");
  const value = `特売なら2本\n<img src=x onerror=alert(1)>${"a".repeat(160)}`;
  await message.fill(value);
  await page.screenshot({ path: info.outputPath("note.png") });
  await page.setViewportSize({ width: 320, height: 280 });
  await expect(message).toBeFocused();
  await expect(message).toBeInViewport({ ratio: 1 });
  const add = page.getByRole("button", { name: "追加", exact: true });
  await expect(add).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("note-keyboard.png") });
  await add.click();
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(page.locator(".note")).toHaveText(value);
  await expect(page.locator("li img")).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".note")).toHaveText(value);
  expect(
    await page
      .locator("main")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.getByLabel("削除").scrollIntoViewIfNeeded();
  page.on("dialog", (d) => d.accept());
  await page.getByLabel("削除").click();
  await expect(page.locator("li")).toHaveCount(0);
});
