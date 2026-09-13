import nodeCrypto from "node:crypto";
import { env } from "./env";

/**
 * AES-256-GCM helpers for the GitHub token at rest (accounts.access_token_enc)
 * and the OAuth state cookie. Layout: iv(12) | tag(16) | ciphertext, base64url.
 */
const KEY = nodeCrypto.createHash("sha256").update(env.tokenKey).digest();

export function encryptSecret(plain: string): string {
  const iv = nodeCrypto.randomBytes(12);
  const cipher = nodeCrypto.createCipheriv("aes-256-gcm", KEY, iv);
  const ct = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url");
}

export function decryptSecret(b64: string): string | null {
  try {
    const buf = Buffer.from(b64, "base64url");
    const decipher = nodeCrypto.createDecipheriv("aes-256-gcm", KEY, buf.subarray(0, 12));
    decipher.setAuthTag(buf.subarray(12, 28));
    return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

export const randomToken = (bytes = 32) => nodeCrypto.randomBytes(bytes).toString("base64url");

/** Deterministic 0..1 hash — stable experiment bucketing without storing first. */
export function hashUnit(subject: string, salt = ""): number {
  const h = nodeCrypto.createHash("sha256").update(`${salt}:${subject}`).digest();
  return h.readUInt32BE(0) / 0xffffffff;
}

/** Timing-safe string compare (OAuth state). */
export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return nodeCrypto.timingSafeEqual(ab, bb);
}
