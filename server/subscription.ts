export type Device = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  expirationTime: number | null;
};
export type Registration = {
  action: "enable" | "disable" | "status";
  subscription: Device;
};

export function allowed(endpoint: string) {
  if (typeof endpoint !== "string" || endpoint.length > 2048) return false;
  // 正規化後の URL と元の URL の両方を照合する。別ポート、認証情報、エスケープ、
  // クエリ文字列、フラグメント、任意のサブドメインは認めない。
  return (
    /^https:\/\/(?:fcm\.googleapis\.com\/(?:fcm\/send|wp)|updates\.push\.services\.mozilla\.com\/wpush\/v[12]|web\.push\.apple\.com)\/[A-Za-z0-9_:-]{16,1900}$/.test(
      endpoint,
    ) && new URL(endpoint).href === endpoint
  );
}
function decode(key: string, length: number) {
  if (
    typeof key !== "string" ||
    key.length !== length ||
    !/^[A-Za-z0-9_-]+$/.test(key)
  )
    throw Error();
  const raw = atob(key.replaceAll("-", "+").replaceAll("_", "/"));
  if (
    btoa(raw).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "") !==
    key
  )
    throw Error();
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
export async function validate(
  input: unknown,
  now: number,
): Promise<Registration | undefined> {
  try {
    const {
      action,
      subscription: {
        endpoint,
        keys: { auth, p256dh },
        expirationTime,
      },
    } = input as Registration;
    if (
      !["enable", "disable", "status"].includes(action) ||
      !allowed(endpoint) ||
      (expirationTime !== null &&
        (!Number.isSafeInteger(expirationTime) ||
          (action === "enable" && expirationTime <= now)))
    )
      return;
    decode(auth, 22);
    const point = decode(p256dh, 87);
    if (point[0] !== 4) return;
    await crypto.subtle.importKey(
      "raw",
      point,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      [],
    );
    return {
      action,
      subscription: { endpoint, keys: { auth, p256dh }, expirationTime },
    };
  } catch {
    return;
  }
}
