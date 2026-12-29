import { type APIRequestContext, expect, type Page } from "@playwright/test";

export async function account(request: APIRequestContext, user: string) {
  const response = await request.get("/api/list", {
    headers: { "x-test-user": user },
  });
  expect(response.status()).toBe(200);
  return (await response.json()).owner as string;
}
export async function start(page: Page, user = "a") {
  await page.goto("/");
  await page.locator("#display").fill(user === "a" ? "あおい" : "はる");
  await page.getByRole("button", { name: "登録" }).click();
  await expect(page.locator("#name")).toBeEnabled();
}
