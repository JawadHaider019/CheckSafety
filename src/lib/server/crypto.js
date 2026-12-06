// Zero-knowledge helpers (Developer Scope section 4). Pure functions: keys are passed in by the caller,
// which reads them from server environment variables. Nothing here logs inputs or outputs.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { normalizeCode } from "../sessionRules.js";

const scryptAsync = promisify(scrypt);
const VAULT_AAD = Buffer.from("checksafe:client-phone-vault:v1");

/** HMAC-SHA256 of a client identifier with the server-only key (not a fixed salt). Hex output. */
export function hmacIdentifier(key, kind, value) {
  if (!key || key.length < 32) throw new Error("HMAC key missing or too short");
  return createHmac("sha256", key).update(`${kind}:${value}`).digest("hex");
}

export const hashClientPhone = (key, e164) => hmacIdentifier(key, "phone", e164);

/** SHA-256 hex, for random tokens (SOS link, verify link) whose hash is stored instead of the token. */
export function sha256Hex(value) {
  return createHash("sha256").update(value).digest("hex");
}

/** URL-safe random token. */
export function randomToken(bytes = 32) {
  return randomBytes(bytes).toString("base64url");
}

function vaultKey(keyB64) {
  const key = Buffer.from(keyB64 ?? "", "base64");
  if (key.length !== 32) throw new Error("Vault encryption key must be 32 bytes, base64-encoded");
  return key;
}

/** AES-256-GCM. Output: "v1:" + base64(iv | authTag | ciphertext). */
export function encryptVaultValue(keyB64, plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", vaultKey(keyB64), iv);
  cipher.setAAD(VAULT_AAD);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString("base64")}`;
}

export function decryptVaultValue(keyB64, stored) {
  if (typeof stored !== "string" || !stored.startsWith("v1:")) throw new Error("Unknown vault format");
  const raw = Buffer.from(stored.slice(3), "base64");
  const decipher = createDecipheriv("aes-256-gcm", vaultKey(keyB64), raw.subarray(0, 12));
  decipher.setAAD(VAULT_AAD);
  decipher.setAuthTag(raw.subarray(12, 28));
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8");
}

/** Salted scrypt hash for Safe / Duress codes. Format: scrypt$<salt>$<hash>, both base64. */
export async function hashCode(code) {
  const salt = randomBytes(16);
  const hash = await scryptAsync(normalizeCode(code), salt, 32);
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export async function verifyCode(code, stored) {
  const [scheme, saltB64, hashB64] = String(stored ?? "").split("$");
  if (scheme !== "scrypt" || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, "base64");
  const actual = await scryptAsync(normalizeCode(code), Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}
