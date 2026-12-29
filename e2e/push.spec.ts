import { createECDH, randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { account } from "./accounts.ts";

test("explicit permission only, subscription toggle, refresh and denial", async ({
  page,
  context,
  request,
  baseURL,
  browserName,
}, info) => {
  await account(request, "a");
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
  await page.goto("/");
  const toggle = page.locator("#push");
  await expect(toggle).toHaveText("通知 OFF");
  await expect(toggle).toBeVisible();
  await expect(page.locator("body")).not.toHaveAttribute(
    "data-requested",
    "yes",
  );
  await expect(page.locator("#add")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("off.png") });
  await toggle.click();
  await expect(toggle).toHaveText("通知 ON");
  await expect(page.locator("body")).toHaveAttribute("data-requested", "yes");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: info.outputPath("on.png") });
  await page.setViewportSize({ width: 1280, height: 844 });
  await page.screenshot({ path: info.outputPath("pc.png") });
  // The other account writes through the real route before the simulated push.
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
    name: "小麦粉",
    message: "特売なら",
    issued: Date.now(),
    due: null,
  });
  await expect(page.locator("li")).toHaveCount(0);
  const updated = page.waitForRequest((r) => r.url().endsWith("/api/list"), {
    timeout: 2500,
  });
  if (browserName === "chromium") {
    const worker = context.serviceWorkers()[0];
    const results = await worker.evaluate(async () => {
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
      return notices;
    });
    expect(results).toHaveLength(4);
    expect(results[0]).toEqual(results[1]);
    expect(JSON.stringify(results)).not.toContain("秘密");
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
