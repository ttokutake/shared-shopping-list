import { expect, test } from "vitest";
import { selectedIndex, stores } from "../../src/flyers/stores";

test("URL で指定した店舗を開き、指定がないか不明なら先頭を開く", () => {
  expect(stores.map((s) => s.id)).toEqual([
    "yokado",
    "garden",
    "fuji",
    "yaoko",
    "inageya",
    "sundrug",
  ]);
  stores.forEach((store, i) => {
    expect(selectedIndex(`#${store.id}`)).toBe(i);
  });
  expect(selectedIndex("")).toBe(0);
  expect(selectedIndex("#missing")).toBe(0);
});
