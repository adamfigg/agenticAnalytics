// Signing and at-rest encryption, both keyed off APP_SECRET.
//
// Two jobs, kept in one file so there is exactly one place a key is derived:
//   - signed tokens for the "connect your Google Analytics" link and the OAuth
//     `state`, so nobody can attach their own Google account to someone else's
//     client record by guessing an id;
//   - AES-256-GCM for the Google refresh token, the one credential we hold that
//     could read a customer's analytics if the database file ever leaked.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

function appSecret(): string {
  const s = process.env.APP_SECRET?.trim();
  if (!s || s.length < 32) {
    throw new Error("APP_SECRET must be set in .env (at least 32 random characters)");
  }
  return s;
}

const b64url = (b: Buffer): string => b.toString("base64url");

/** A short-lived, tamper-proof token carrying a client id. */
export function signToken(clientId: string, ttlSeconds = 7 * 24 * 3600): string {
  const payload = b64url(Buffer.from(JSON.stringify({ c: clientId, e: Math.floor(Date.now() / 1000) + ttlSeconds })));
  const mac = b64url(createHmac("sha256", appSecret()).update(payload).digest());
  return `${payload}.${mac}`;
}

/** Returns the client id, or null when the token is forged, malformed or expired. */
export function verifyToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const [payload, mac] = token.split(".");
  if (!payload || !mac) return null;
  const expected = createHmac("sha256", appSecret()).update(payload).digest();
  const given = Buffer.from(mac, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const { c, e } = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { c: string; e: number };
    if (typeof c !== "string" || typeof e !== "number" || e < Date.now() / 1000) return null;
    return c;
  } catch {
    return null;
  }
}

function key(): Buffer {
  return createHash("sha256").update(`enc:${appSecret()}`).digest();
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(), iv);
  const body = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return [iv, c.getAuthTag(), body].map(b64url).join(".");
}

export function decrypt(sealed: string): string {
  const [iv, tag, body] = sealed.split(".").map((p) => Buffer.from(p, "base64url"));
  if (!iv || !tag || !body) throw new Error("malformed ciphertext");
  const d = createDecipheriv("aes-256-gcm", key(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString("utf8");
}
