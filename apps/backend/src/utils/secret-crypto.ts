import crypto from "crypto";
import { env } from "../config/env.config";

/**
 * Authenticated Symmetric Encryption (AES-256-GCM) for sensitive API keys stored in PostgreSQL `global_configs`.
 *
 * Why AES-256-GCM instead of a one-way hash (SHA-256/bcrypt)?
 * - Outbound integrations (e.g. Warehouse 7 `X-Api-Key`) require sending the original key in HTTP headers,
 *   which a one-way hash cannot reconstruct.
 * - AES-256-GCM stores only random IV + auth tag + ciphertext (`enc:v1:<iv>:<tag>:<cipher>`) in PostgreSQL,
 *   making the raw API key completely unreadable in `pg_dump` backups and DB queries, while only the backend
 *   holding the server-side `.env` secret (`CONFIG_ENCRYPTION_KEY` or `JWT_SECRET`) can decrypt it in memory.
 */

const ENC_PREFIX = "enc:v1:";
const KEY_SALT = "scada-widatra-global-configs-aes256gcm-v1";

let cachedMasterKey: Buffer | null = null;
let cachedSeedMarker = "";

function getMasterKey(): Buffer {
  const seed = (env.configEncryptionKey && env.configEncryptionKey.trim()) || env.jwtSecret;
  if (cachedMasterKey && cachedSeedMarker === seed) {
    return cachedMasterKey;
  }
  cachedMasterKey = crypto.scryptSync(seed, KEY_SALT, 32);
  cachedSeedMarker = seed;
  return cachedMasterKey;
}

export function isEncryptedConfigSecret(value: unknown): boolean {
  return typeof value === "string" && value.startsWith(ENC_PREFIX);
}

export function encryptConfigSecret(plaintext: string): string {
  const clean = String(plaintext || "").trim();
  if (!clean) return "";
  if (clean.startsWith(ENC_PREFIX)) return clean;

  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("hex")}:${authTag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptConfigSecret(stored: unknown): {
  plaintext: string;
  wasEncrypted: boolean;
  decryptFailed: boolean;
} {
  if (typeof stored !== "string") {
    return { plaintext: "", wasEncrypted: false, decryptFailed: false };
  }
  const clean = stored.trim();
  if (!clean) {
    return { plaintext: "", wasEncrypted: false, decryptFailed: false };
  }
  if (!clean.startsWith(ENC_PREFIX)) {
    return { plaintext: clean, wasEncrypted: false, decryptFailed: false };
  }

  try {
    const body = clean.slice(ENC_PREFIX.length);
    const parts = body.split(":");
    if (parts.length !== 3) {
      return { plaintext: "", wasEncrypted: true, decryptFailed: true };
    }
    const [ivHex, tagHex, cipherHex] = parts;
    const iv = Buffer.from(ivHex, "hex");
    const authTag = Buffer.from(tagHex, "hex");
    const ciphertext = Buffer.from(cipherHex, "hex");
    if (iv.length !== 12 || authTag.length !== 16 || ciphertext.length === 0) {
      return { plaintext: "", wasEncrypted: true, decryptFailed: true };
    }

    const key = getMasterKey();
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
    return { plaintext: decrypted, wasEncrypted: true, decryptFailed: false };
  } catch {
    return { plaintext: "", wasEncrypted: true, decryptFailed: true };
  }
}

/**
 * Non-reversible SHA-256 fingerprint for safe audit/verification in DB without exposing the raw secret.
 */
export function hashSecretFingerprint(plaintext: string): string {
  const clean = String(plaintext || "").trim();
  if (!clean) return "";
  return `sha256:${crypto.createHash("sha256").update(clean, "utf8").digest("hex").slice(0, 16)}`;
}
