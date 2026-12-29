export const retryWindow = 600000;
export const day = 86_400_000;
export const purchaseRetention = 7 * day;
export const today = (now: number) =>
  new Date(now + 9 * 3600000).toISOString().slice(0, 10);
export interface Item {
  id: string;
  name: string;
  due: string | null;
  message: string;
  author: string;
  bought: number | null;
  version: number;
}
export type Change =
  | {
      kind: "add";
      author: string;
      id: string;
      name: string;
      message?: string;
      due: string | null;
      issued: number;
    }
  | { kind: "buy" | "undo" | "delete"; id: string; version: number };
export type Snapshot = {
  owner: string;
  now: number;
  items: Item[];
  pushKey?: string;
};

export function normalizeName(name: unknown) {
  if (typeof name !== "string" || name.length > 24) return;
  const normalized = name.normalize("NFKC").trim();
  if (
    !normalized ||
    normalized.length > 24 ||
    normalized.includes("@") ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(name) ||
    !/[^\p{Default_Ignorable_Code_Point}\s]/u.test(normalized)
  )
    return;
  return normalized;
}
export function valid(value: unknown, now: number): value is Change {
  const change = value as Change;
  if (
    !change ||
    typeof change.id !== "string" ||
    !/^[a-f0-9-]{36}$/.test(change.id)
  )
    return false;
  if (change.kind === "add") {
    const { name, due, issued } = change;
    return (
      !!normalizeName(change.author) &&
      typeof name === "string" &&
      name.trim().length > 0 &&
      name.length <= 80 &&
      (change.message === undefined ||
        (typeof change.message === "string" && change.message.length <= 200)) &&
      (due === null ||
        (typeof due === "string" &&
          /^\d{4}-\d\d-\d\d$/.test(due) &&
          due >= today(now) &&
          Number.isFinite(Date.parse(due)) &&
          new Date(due).toISOString().startsWith(due))) &&
      Number.isSafeInteger(issued) &&
      issued <= now + 5000 &&
      issued > now - retryWindow
    );
  }
  return (
    ["buy", "undo", "delete"].includes(change.kind) &&
    Number.isSafeInteger(change.version) &&
    change.version >= 0
  );
}
export function visible(items: Item[], now: number) {
  return items.filter(
    (i) => i.bought === null || i.bought + purchaseRetention > now,
  );
}
