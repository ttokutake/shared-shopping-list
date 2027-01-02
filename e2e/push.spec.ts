import { createECDH, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { account, start } from "./accounts.ts";

test("explicit permission only, subscription toggle, refresh and denial", async ({
  page,
  context,
  request,
  baseURL,
  browserName,
}, info) => {
  const owner = await account(request, "b");
  await page.setExtraHTTPHeaders({ "x-test-user": "a" });
  await page.setViewportSize({ width: 320, height: 640 });
  const device = {
    endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`,
    expirationTime: null,
    keys: {
      p256dh: createECDH("prime256v1").generateKeys().toString("base64url"),
      auth: randomBytes(16).toString("base64url"),
    },
  };
  await page.addInitScript((data) => {
    let permission = "default";
    Object.defineProperty(window, "Notification", {
      value: {
        get permission() {
          return permission;
        },
        requestPermission: async () => {
          document.body.dataset.requested = "yes";
          permission = document.body.dataset.refuse ? "denied" : "granted";
          return permission;
        },
      },
    });
    Object.defineProperty(window, "PushManager", { value: class {} });
    const sub = {
      ...data,
      unsubscribe: async () => {
        sessionStorage.removeItem("sub");
        return true;
      },
    };
    Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", {
      get: () => ({
        getSubscription: async () =>
          sessionStorage.getItem("sub") ? sub : null,
        subscribe: async (opts: PushSubscriptionOptionsInit) => {
          if (
            !opts.userVisibleOnly ||
            !opts.applicationServerKey ||
            permission !== "granted"
          )
            throw Error();
          sessionStorage.setItem("sub", "yes");
          return sub;
        },
      }),
    });
  }, device);
  await start(page);
  const toggle = page.locator("#push");
  await expect(toggle).toHaveText("通知 OFF");
  await expect(toggle).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute(
    "data-requested",
    "yes",
  );
  await expect(page.locator("#add")).toBeInViewport({ ratio: 1 });
  const edit = page.getByRole("button", { name: "名前変更" });
  const layout = async (state: string) => {
    for (const width of [280, 320, 390, 1280]) {
      await page.setViewportSize({ width, height: width <= 320 ? 568 : 844 });
      const logo = page.locator("h1 img");
      await expect(logo).toBeVisible();
      await expect(logo).toHaveAttribute("alt", "");
      await expect
        .poll(() => logo.evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBe(192);
      const heading = await page.locator("h1").boundingBox();
      const name = await edit.boundingBox();
      const push = await toggle.boundingBox();
      if (!heading || !name || !push) throw Error("Missing header");
      expect(name.y).toBe(push.y);
      expect(name.x + name.width).toBeLessThan(push.x);
      expect(push.x + push.width).toBeLessThanOrEqual(width - 16);
      for (const button of [name, push]) {
        expect(button.width).toBeGreaterThanOrEqual(44);
        expect(button.height).toBeGreaterThanOrEqual(44);
      }
      if (width >= 320) {
        expect(heading.x + heading.width).toBeLessThan(name.x);
        expect(heading.y).toBeLessThan(name.y + name.height);
      } else {
        expect(heading.y + heading.height).toBeLessThan(name.y);
      }
      await page.screenshot({ path: info.outputPath(`${state}-${width}.png`) });
    }
  };
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await layout("off");
  await toggle.click();
  await expect(toggle).toHaveText("通知 ON");
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("body")).toHaveAttribute("data-requested", "yes");
  await layout("on");
  // 模擬プッシュの前に、別アカウントから実際のルート経由で書き込む。
  const id = crypto.randomUUID();
  const change = async (data: object) => {
    const response = await request.post("/api/list", {
      headers: { "x-test-user": "b", origin: String(baseURL) },
      data: { owner, id, ...data },
    });
    expect(response.status()).toBe(200);
  };
  await change({
    kind: "add",
    author: "はる",
    name: "小麦粉",
    message: "特売なら",
    issued: Date.now(),
    due: null,
  });
  await expect(page.locator("li")).toHaveCount(0);
  // 相手の変更を再描画しても、入力中の内容とキーボードの状態を保つ。
  await page.setViewportSize({ width: 320, height: 280 });
  const draft = page.getByLabel("品名");
  const due = page.getByLabel("いつまでに");
  await due.fill("2099-12-31");
  await draft.fill("編集中");
  await expect(draft).toBeFocused();
  const updated = page.waitForRequest((r) => r.url().endsWith("/api/list"), {
    timeout: 2500,
  });
  if (browserName === "chromium") {
    const worker = context.serviceWorkers()[0];
    const { id: eventId, notices } = await worker.evaluate(async () => {
      const scope = self as unknown as {
        registration: { showNotification: unknown };
        dispatchEvent: (event: Event) => void;
      };
      const notices: unknown[] = [];
      scope.registration.showNotification = async (
        title: string,
        options: NotificationOptions,
      ) => {
        notices.push({ title, ...options });
      };
      const id = crypto.randomUUID();
      for (const kind of ["add", "add", "buy", "delete", "undo"]) {
        let finished: Promise<unknown> | undefined;
        const event = Object.assign(new Event("push"), {
          data: { json: () => ({ id, kind, name: "秘密" }) },
          waitUntil: (p: Promise<unknown>) => {
            finished = p;
          },
        });
        scope.dispatchEvent(event);
        await finished;
      }
      return { id, notices };
    });
    const notice = (body: string) => ({
      title: "Shopping Hub",
      body,
      tag: `list-${eventId}`,
      renotify: false,
    });
    expect(notices).toEqual([
      notice("品物が追加されました"),
      notice("品物が追加されました"),
      notice("品物が購入済みになりました"),
      notice("品物が削除されました"),
    ]);
  } else {
    await page.evaluate(() =>
      navigator.serviceWorker.dispatchEvent(
        new MessageEvent("message", {
          origin: location.origin,
          data: "list-changed",
        }),
      ),
    );
  }
  await updated;
  await expect(page.locator("li")).toContainText("小麦粉", { timeout: 2500 });
  await expect(page.locator("li")).toContainText("特売なら");
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("編集中");
  await expect(due).toHaveValue("2099-12-31");
  await toggle.click();
  await expect(toggle).toHaveText("通知 OFF");
  await change({ kind: "delete", version: 0 });
  await page.reload();
  await expect(toggle).toBeVisible();
  await page.evaluate(() => {
    document.body.dataset.refuse = "yes";
  });
  await toggle.click();
  await expect(page.locator("#push-status")).toContainText("許可");
  await expect(toggle).toHaveText("通知 OFF");
  await expect(page.getByLabel("品名")).toBeEnabled();
  expect(await page.evaluate(() => caches.keys())).toEqual([]);
});
