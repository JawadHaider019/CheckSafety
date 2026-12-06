import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import {
  decryptVaultValue,
  encryptVaultValue,
  hashClientPhone,
  hashCode,
  verifyCode,
} from "../../src/lib/server/crypto.js";
import { toE164 } from "../../src/lib/phone.js";
import { validateSessionInput } from "../../src/lib/sessionRules.js";
import { STAGE1_TEXT, stage2Text } from "../../src/lib/server/messages.js";

const HMAC_KEY = randomBytes(32).toString("hex");
const VAULT_KEY = randomBytes(32).toString("base64");

test("client phone hash is keyed: same number + same key match, a different key does not", () => {
  const a = hashClientPhone(HMAC_KEY, "+447700900123");
  assert.equal(a, hashClientPhone(HMAC_KEY, "+447700900123"));
  assert.notEqual(a, hashClientPhone(randomBytes(32).toString("hex"), "+447700900123"));
  assert.notEqual(a, hashClientPhone(HMAC_KEY, "+447700900124"));
  assert.match(a, /^[0-9a-f]{64}$/);
});

test("HMAC refuses a missing or short key", () => {
  assert.throws(() => hashClientPhone("", "+447700900123"));
  assert.throws(() => hashClientPhone("short", "+447700900123"));
});

test("vault encryption round-trips and never contains the plaintext", () => {
  const stored = encryptVaultValue(VAULT_KEY, "+447700900123");
  assert.ok(stored.startsWith("v1:"));
  assert.ok(!stored.includes("7700900123"));
  assert.equal(decryptVaultValue(VAULT_KEY, stored), "+447700900123");
  assert.notEqual(stored, encryptVaultValue(VAULT_KEY, "+447700900123"), "random IV each time");
});

test("vault decryption fails with the wrong key or tampered data", () => {
  const stored = encryptVaultValue(VAULT_KEY, "+447700900123");
  assert.throws(() => decryptVaultValue(randomBytes(32).toString("base64"), stored));
  const tampered = `v1:${Buffer.from(Buffer.from(stored.slice(3), "base64").map((b, i) => (i === 40 ? b ^ 1 : b))).toString("base64")}`;
  assert.throws(() => decryptVaultValue(VAULT_KEY, tampered));
});

test("codes are stored as salted hashes and compared case-insensitively", async () => {
  const stored = await hashCode("ab12");
  assert.ok(!stored.includes("ab12") && !stored.includes("AB12"));
  assert.notEqual(stored, await hashCode("ab12"), "salted");
  assert.equal(await verifyCode(" AB12 ", stored), true);
  assert.equal(await verifyCode("ab13", stored), false);
  assert.equal(await verifyCode("ab12", "garbage"), false);
});

test("phone numbers normalise to E.164 for every launch country", () => {
  assert.equal(toE164("07700 900123", "GB"), "+447700900123");
  assert.equal(toE164("+44 7700 900123", "US"), "+447700900123");
  assert.equal(toE164("0044 7700 900123", "GB"), "+447700900123");
  assert.equal(toE164("(415) 555-0100", "US"), "+14155550100");
  assert.equal(toE164("1 415 555 0100", "CA"), "+14155550100");
  assert.equal(toE164("0412 345 678", "AU"), "+61412345678");
  assert.equal(toE164("021 123 4567", "NZ"), "+64211234567");
  assert.equal(toE164("0151 23456789", "DE"), "+4915123456789");
  assert.equal(toE164("085 123 4567", "IE"), "+353851234567");
  assert.equal(toE164("hello", "GB"), null);
  assert.equal(toE164("123", "GB"), null);
  assert.equal(toE164("", "GB"), null);
});

test("session input validation", () => {
  const ok = { address: "1 High St", durationMins: 60, safeCode: "1234", duressCode: "9876" };
  assert.equal(validateSessionInput(ok), null);
  assert.match(validateSessionInput({ ...ok, address: " " }), /address/);
  assert.match(validateSessionInput({ ...ok, durationMins: 14 }), /Duration/);
  assert.match(validateSessionInput({ ...ok, durationMins: 241 }), /Duration/);
  assert.match(validateSessionInput({ ...ok, duressCode: "1234" }), /different/);
  assert.match(validateSessionInput({ ...ok, duressCode: " 1234 " }), /different/);
  assert.equal(validateSessionInput({ ...ok, safeCode: "sos1" }), null);
  assert.match(validateSessionInput({ ...ok, safeCode: "sos" }), /4–12|reserved/);
  assert.match(validateSessionInput({ ...ok, safeCode: "SOSS", duressCode: "sos" }), /4–12|reserved/);
  assert.match(validateSessionInput({ ...ok, safeCode: "12" }), /4–12/);
});

test("Stage 1 text is the scope's exact wording; Stage 2 includes the address and local instructions", () => {
  assert.equal(
    STAGE1_TEXT,
    "⚠️ Vigilant Alert: Your session timer has expired. You have 5 minutes to enter your Safe Code before emergency contacts are alerted."
  );
  const msg = stage2Text({ reason: "EXPIRED", address: "1 High St", countryCode: "AU" });
  assert.match(msg, /1 High St/);
  assert.match(msg, /000/);
});
