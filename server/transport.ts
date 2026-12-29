import { Buffer } from "node:buffer";
import { createECDH } from "node:crypto";
import { generateRequestDetails } from "web-push";
import type { Transport } from "./push.ts";
import { allowed } from "./subscription.ts";

export interface PushConfig {
  VAPID_PRIVATE_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_SUBJECT?: string;
}

export function sender(config: PushConfig): Transport | undefined {
  const {
    VAPID_PRIVATE_KEY: privateKey,
    VAPID_PUBLIC_KEY: publicKey,
    VAPID_SUBJECT: subject,
  } = config;
  if (
    !privateKey ||
    !publicKey ||
    !subject ||
    !/^[A-Za-z0-9_-]{43}$/.test(privateKey) ||
    !/^B[A-Za-z0-9_-]{86}$/.test(publicKey) ||
    !/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+$/.test(subject)
  )
    return;
  try {
    const signingKey = createECDH("prime256v1");
    signingKey.setPrivateKey(Buffer.from(privateKey, "base64url"));
    if (signingKey.getPublicKey().toString("base64url") !== publicKey) return;
  } catch {
    return;
  }
  return {
    publicKey,
    async encode(device, data, ttl) {
      if (!allowed(device.endpoint)) throw Error("Unsupported push service");
      const details = generateRequestDetails(device, data, {
        TTL: ttl,
        contentEncoding: "aes128gcm",
        vapidDetails: { privateKey, publicKey, subject },
      });
      const h = details.headers;
      if (
        details.endpoint !== device.endpoint ||
        details.method !== "POST" ||
        !h.Authorization?.startsWith("vapid ") ||
        h["Content-Encoding"] !== "aes128gcm" ||
        h.TTL !== ttl ||
        !details.body?.length
      )
        throw Error("Invalid push request");
      return {
        headers: {
          Authorization: h.Authorization,
          "Content-Encoding": h["Content-Encoding"],
          "Content-Type": h["Content-Type"],
          TTL: String(ttl),
          Urgency: h.Urgency,
        },
        body: details.body,
      };
    },
    request: (url, init) => fetch(url, init),
  };
}
