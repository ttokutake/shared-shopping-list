import { createContext, useContext, useLayoutEffect } from "react";

// 掲載情報から画像・PDF・公式ビューアの読み込みまで、画面の待ち状態を更新ボタンと共有する。
export const LoadingContext = createContext<(loading: boolean) => void>(
  () => {},
);

export function Loading({
  label = "公式チラシを読み込んでいます…",
}: {
  label?: string;
}) {
  const setLoading = useContext(LoadingContext);
  useLayoutEffect(() => {
    setLoading(true);
    return () => setLoading(false);
  }, [setLoading]);
  return (
    <>
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </>
  );
}
