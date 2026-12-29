import { expect, test } from "@playwright/test";
import { account, start } from "./accounts.ts";

test.use({
  hasTouch: true,
  isMobile: true,
  extraHTTPHeaders: { "x-test-user": "a" },
});

test("the name is plain text and only Change opens the editor", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  const viewer = page.locator("#viewer");
  const edit = page.getByRole("button", { name: "表示名を変更" });
  const dialog = page.getByRole("dialog");
  await expect(edit).toHaveText("変更");
  await expect(edit).toHaveAccessibleDescription("あおい");
  await viewer.click();
  await viewer.tap();
  expect(
    await viewer.evaluate((el) => {
      el.focus();
      return (
        el.tabIndex === -1 &&
        document.activeElement !== el &&
        !el.closest('button, a, [role="button"]')
      );
    }),
  ).toBe(true);
  await expect(dialog).toBeHidden();
  await edit.tap();
  await expect(dialog).toHaveAccessibleName("表示名の変更");
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("#display")).toBeFocused();
});

test("delete dialog cancels safely, respects remote changes and submits once", async ({
  page,
  request,
  baseURL,
}, info) => {
  const owner = await account(request, "b");
  const id = crypto.randomUUID();
  const send = async (change: object) => {
    const r = await request.post("/api/list", {
      headers: { "x-test-user": "b", origin: String(baseURL) },
      data: { ...change, owner },
    });
    expect(r.status()).toBe(200);
  };
  const add = async (id: string, name: string) =>
    send({
      kind: "add",
      id,
      name,
      author: "はる",
      due: null,
      issued: Date.now(),
    });
  const long = "<b>牛乳</b>".padEnd(80, "茶");
  await add(id, long);
  await page.setViewportSize({ width: 320, height: 568 });
  await start(page);
  await page.locator("#name").fill("未送信");
  const calls: string[] = [];
  page.on("request", (req) => {
    if (req.url().endsWith("/api/list")) calls.push(req.method());
  });
  const remove = page.locator("li .remove").first();
  const dialog = page.getByRole("dialog");
  const keep = dialog.getByRole("button", { name: "キャンセル" });
  const confirm = dialog.getByRole("button", { name: "削除" });
  await remove.tap();
  await expect(dialog).toHaveAccessibleName(`『${long}』を削除しますか？`);
  await expect(dialog.locator("b")).toHaveCount(0);
  await expect(keep).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(confirm).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(keep).toBeFocused();
  for (const [width, height] of [
    [320, 568],
    [320, 280],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(keep).toBeInViewport({ ratio: 1 });
    await expect(confirm).toBeInViewport({ ratio: 1 });
    expect(
      await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBe(true);
    await page.screenshot({
      path: info.outputPath(`delete-${width}-${height}.png`),
    });
  }
  await page.keyboard.press("Escape");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await keep.click();
  await expect(remove).toBeFocused();
  await expect(page.locator("#name")).toHaveValue("未送信");
  expect(calls).toEqual([]);
  await remove.click();
  await send({ kind: "buy", id, version: 0 });
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(dialog).toBeHidden();
  await expect(page.locator(".done li")).toHaveCount(1);
  expect(calls).toEqual(["GET"]);
  await remove.click();
  const other = crypto.randomUUID();
  await add(other, "牛乳");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.locator("li")).toHaveCount(2);
  await expect(dialog).toBeVisible();
  await confirm.evaluate((el: HTMLButtonElement) => {
    el.click();
    el.click();
  });
  await expect(page.locator("li")).toHaveCount(1);
  await expect(page.locator("li strong")).toHaveText("牛乳");
  expect(calls).toEqual(["GET", "GET", "POST"]);
  await remove.tap();
  await page.screenshot({ path: info.outputPath("delete.png") });
  await send({ kind: "buy", id: other, version: 0 });
  await confirm.click();
  await expect(page.locator(".done li strong")).toHaveText("牛乳");
  await send({ kind: "delete", id: other, version: 1 });
});
