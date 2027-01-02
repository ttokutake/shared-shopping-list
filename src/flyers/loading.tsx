export function Loading({
  label = "公式チラシを読み込んでいます…",
}: {
  label?: string;
}) {
  return (
    <>
      <span className="spinner" aria-hidden="true" />
      <span className="sr-only">{label}</span>
    </>
  );
}
