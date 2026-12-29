import { type APIRequestContext, expect } from "@playwright/test";

export async function account(request: APIRequestContext, user: string) {
  const headers = { "x-test-user": user };
  const response = await request.get("/api/profile", { headers });
  expect(response.status()).toBe(200);
  const { owner, viewer, revision } = await response.json();
  const name = user === "a" ? "あおい" : "はる";
  if (viewer !== name) {
    const saved = await request.post("/api/profile", {
      headers: { ...headers, origin: new URL(response.url()).origin },
      data: { owner, revision, name },
    });
    expect(saved.status()).toBe(200);
  }
  return owner as string;
}
