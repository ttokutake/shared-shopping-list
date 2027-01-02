export const stores = [
  {
    id: "yokado",
    name: "イトーヨーカドー",
    branch: "浦和店",
  },
  {
    id: "garden",
    name: "ザ・ガーデン自由が丘",
    branch: "浦和店",
  },
  {
    id: "fuji",
    name: "富士ガーデン",
    branch: "浦和コルソ店",
  },
  {
    id: "yaoko",
    name: "ヤオコー",
    branch: "浦和パルコ店",
  },
  {
    id: "inageya",
    name: "いなげや",
    branch: "浦和ときわ店",
  },
  { id: "sundrug", name: "サンドラッグ", branch: "浦和店" },
] as const;

export function selectedIndex(hash: string) {
  const index = stores.findIndex((store) => hash === `#${store.id}`);
  return Math.max(index, 0);
}
