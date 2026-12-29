// No fetch handler or cache. Navigation and every API request go through Access.
const bodies = new Map([
  ["add", "品物が追加されました"],
  ["buy", "品物が購入済みになりました"],
  ["delete", "品物が削除されました"],
]);
self.addEventListener("push", (event) => {
  let data;
  try {
    data = event.data?.json();
  } catch {
    return;
  }
  if (
    !bodies.has(data?.kind) ||
    typeof data.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(data.id)
  )
    return;
  event.waitUntil(
    Promise.all([
      self.registration.showNotification("共有買い物リスト", {
        body: bodies.get(data.kind),
        tag: `list-${data.id}`,
        renotify: false,
      }),
      self.clients
        .matchAll({ type: "window", includeUncontrolled: true })
        .then((windows) => {
          for (const client of windows)
            if (new URL(client.url).pathname === "/")
              client.postMessage("list-changed");
        }),
    ]),
  );
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({
        type: "window",
        includeUncontrolled: true,
      });
      const existing = windows.find(
        (client) => client.url === `${self.location.origin}/`,
      );
      if (!existing) return self.clients.openWindow("/");
      existing.postMessage("list-changed");
      return existing.focus();
    })(),
  );
});
