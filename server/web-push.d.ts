// リクエストの組み立てだけに使う。送信には必ず Workers の fetch を使う。
declare module "web-push" {
  export function generateRequestDetails(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options: {
      TTL: number;
      contentEncoding: "aes128gcm";
      vapidDetails: { subject: string; publicKey: string; privateKey: string };
    },
  ): {
    endpoint: string;
    method: string;
    headers: {
      Authorization: string;
      "Content-Encoding": string;
      "Content-Type": string;
      TTL: number;
      Urgency: string;
    };
    body: Uint8Array;
  };
}
