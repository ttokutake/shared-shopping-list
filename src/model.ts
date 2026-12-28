export const day = 86_400_000;
export const today = (now: number) =>
  new Date(now + 9 * 3600000).toISOString().slice(0, 10);
export interface Item {
  id: string;
  name: string;
  due: string | null;
  author: string;
  bought: number | null;
  version: number;
}
export type Change =
  | {
      kind: "add";
      id: string;
      name: string;
      due: string | null;
      issued: number;
    }
  | { kind: "buy" | "undo" | "delete"; id: string; version: number };
export type Snapshot = { now: number; items: Item[]; viewer: string };
export function valid(change: Change, now: number) {
  if (
    !change ||
    typeof change.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(change.id)
  )
    return false;
  if (change.kind === "add") {
    const { name, due, issued } = change;
    return (
      typeof name === "string" &&
      name.trim().length > 0 &&
      name.length <= 80 &&
      (due === null ||
        (typeof due === "string" &&
          /^\d{4}-\d\d-\d\d$/.test(due) &&
          due >= today(now) &&
          Number.isFinite(Date.parse(due)) &&
          new Date(due).toISOString().startsWith(due))) &&
      Number.isSafeInteger(issued) &&
      issued <= now + 5000 &&
      issued > now - 600000
    );
  }
  return (
    ["buy", "undo", "delete"].includes(change.kind) &&
    Number.isSafeInteger(change.version) &&
    change.version >= 0
  );
}
export function visible(items: Item[], now: number) {
  return items.filter((i) => i.bought === null || i.bought + day > now);
}
