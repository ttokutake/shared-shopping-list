// Test-only receiver. Uses Node primitives independently of web-push and http_ece.
import assert from "node:assert/strict";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";

function verifyVapid(headers, vapid, origin) {
  const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(
    headers.Authorization,
  );
  assert.ok(match, "Expected VAPID authorization");
  const [, head, claims, signature, publicKey] = match;
  assert.ok(publicKey === vapid.VAPID_PUBLIC_KEY);
  const point = Buffer.from(publicKey, "base64url");
  const key = createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
  });
  assert.ok(
    verify(
      "sha256",
      Buffer.from([head, claims].join(".")),
      { key, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
  );
  const json = (part) =>
    JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
  assert.deepEqual(json(head), { typ: "JWT", alg: "ES256" });
  const { aud, sub, exp } = json(claims);
  assert.ok(aud === origin && sub === vapid.VAPID_SUBJECT);
  const now = Math.floor(Date.now() / 1000);
  assert.ok(Number.isInteger(exp) && exp > now && exp <= now + 86400);
}

export function receiver() {
  const client = createECDH("prime256v1");
  const key = client.generateKeys();
  const auth = randomBytes(16);
  return {
    keys: {
      auth: auth.toString("base64url"),
      p256dh: key.toString("base64url"),
    },
    read(row, vapid, origin) {
      const headers = JSON.parse(row.headers);
      verifyVapid(headers, vapid, origin);
      assert.equal(headers["Content-Encoding"], "aes128gcm");
      assert.equal(headers["Content-Type"], "application/octet-stream");
      assert.ok(+headers.TTL > 0 && +headers.TTL <= 300);
      // RFC 8291 sections 3 and 4. This application sends one small record.
      const bytes = Buffer.from(row.payload);
      const salt = bytes.subarray(0, 16);
      assert.equal(bytes[20], 65);
      const ephemeral = bytes.subarray(21, 86);
      const record = bytes.subarray(86);
      assert.ok(record.length <= bytes.readUInt32BE(16));
      const info = Buffer.concat([
        Buffer.from("WebPush: info\0"),
        key,
        ephemeral,
      ]);
      const ikm = hkdfSync(
        "sha256",
        client.computeSecret(ephemeral),
        auth,
        info,
        32,
      );
      const cek = hkdfSync(
        "sha256",
        ikm,
        salt,
        "Content-Encoding: aes128gcm\0",
        16,
      );
      const nonce = hkdfSync(
        "sha256",
        ikm,
        salt,
        "Content-Encoding: nonce\0",
        12,
      );
      const decipher = createDecipheriv("aes-128-gcm", cek, nonce);
      decipher.setAuthTag(record.subarray(-16));
      const plain = Buffer.concat([
        decipher.update(record.subarray(0, -16)),
        decipher.final(),
      ]);
      const end = plain.lastIndexOf(2);
      assert.ok(end > 0 && plain.subarray(end + 1).every((x) => x === 0));
      const data = JSON.parse(plain.subarray(0, end).toString("utf8"));
      assert.deepEqual(Object.keys(data).sort(), ["id", "kind"]);
      return { ...data, status: row.status };
    },
  };
}
