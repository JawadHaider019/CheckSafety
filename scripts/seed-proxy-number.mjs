#!/usr/bin/env node
// Adds a proxy number to "User_Proxy_Numbers" by hand — BACKEND_SETUP.md step 3.
//
//   node scripts/seed-proxy-number.mjs --email worker@example.com --list
//   node scripts/seed-proxy-number.mjs --email worker@example.com --number +447700900100
//   node scripts/seed-proxy-number.mjs --email worker@example.com --number +447700900100 --status RESERVED
//   node scripts/seed-proxy-number.mjs --email worker@example.com --release +447700900100
//
// Billing assigns numbers automatically in milestone 5 (Core 1 / Pro 2 / Elite 5 / staff seat 1); until
// then this is how a number gets into the table so the session picker and masked calls can be tested.
// It only writes the row — buying the number in Twilio and pointing its webhooks at /api/twilio/sms and
// /api/twilio/voice is a separate, Twilio-side step.
//
// Reads NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY from the environment or .env.local.
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";

const COUNTRIES = ["GB", "US", "CA", "AU", "NZ", "DE", "IE"];
const STATUSES = ["ACTIVE", "RESERVED", "RELEASED"];

function loadEnv() {
  const env = { ...process.env };
  const file = path.join(process.cwd(), ".env.local");
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)$/);
      if (m && !env[m[1]]) env[m[1]] = m[2].trim();
    }
  }
  return env;
}

function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? "").trim();
}

/** Supabase has no "find auth user by email", so page through the admin list. */
async function findUserId(db, email) {
  const wanted = email.toLowerCase();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) throw new Error(error.message);
    const hit = data.users.find((u) => (u.email ?? "").toLowerCase() === wanted);
    if (hit) return hit.id;
    if (data.users.length < 200) return null;
  }
  return null;
}

async function main() {
  const env = loadEnv();
  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY. See .env.example.");
    return 1;
  }
  const email = arg("email");
  if (!email) {
    console.error("Usage: node scripts/seed-proxy-number.mjs --email <account email> [--list | --number +44... | --release +44...]");
    return 1;
  }

  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const userId = await findUserId(db, email);
  if (!userId) {
    console.error(`No account found for ${email}.`);
    return 1;
  }

  const show = async () => {
    const { data, error } = await db
      .from("User_Proxy_Numbers")
      .select("Twilio_Number,Country_Code,Assigned_Order,Status")
      .eq("User_ID", userId)
      .order("Assigned_Order");
    if (error) throw new Error(error.message);
    if (!data.length) console.log(`${email}: no proxy numbers.`);
    else {
      console.log(`${email}:`);
      for (const n of data) console.log(`  ${n.Assigned_Order}. ${n.Twilio_Number}  ${n.Country_Code}  ${n.Status}`);
    }
  };

  const release = arg("release");
  if (release) {
    const { error } = await db
      .from("User_Proxy_Numbers")
      .update({ Status: "RELEASED" })
      .eq("User_ID", userId)
      .eq("Twilio_Number", release);
    if (error) throw new Error(error.message);
    console.log(`Released ${release}.`);
    await show();
    return 0;
  }

  const number = arg("number");
  if (!number) {
    await show();
    return 0;
  }
  if (!/^\+[1-9]\d{6,14}$/.test(number)) {
    console.error(`"${number}" is not E.164 (for example +447700900100).`);
    return 1;
  }

  const { data: user, error: userErr } = await db.from("User").select("Country_Code").eq("id", userId).single();
  if (userErr) throw new Error(userErr.message);

  const country = (arg("country") || user.Country_Code || "GB").toUpperCase();
  if (!COUNTRIES.includes(country)) {
    console.error(`Country must be one of ${COUNTRIES.join(", ")}.`);
    return 1;
  }
  // The session picker only offers numbers whose country matches the worker's, so warn rather than
  // silently insert a number they will never be able to pick.
  if (country !== user.Country_Code) {
    console.warn(`Warning: ${email} is set to ${user.Country_Code}, so a ${country} number won't appear in their picker.`);
  }

  const status = (arg("status") || "ACTIVE").toUpperCase();
  if (!STATUSES.includes(status)) {
    console.error(`Status must be one of ${STATUSES.join(", ")}.`);
    return 1;
  }

  const { data: existing, error: listErr } = await db
    .from("User_Proxy_Numbers")
    .select("id,Assigned_Order,Twilio_Number")
    .eq("User_ID", userId);
  if (listErr) throw new Error(listErr.message);

  const mine = existing.find((n) => n.Twilio_Number === number);
  if (mine) {
    const { error } = await db.from("User_Proxy_Numbers").update({ Status: status, Country_Code: country }).eq("id", mine.id);
    if (error) throw new Error(error.message);
    console.log(`Updated ${number} (order ${mine.Assigned_Order}) to ${status}.`);
  } else {
    // Assigned_Order 1 is the primary: the one kept after a failed renewal (scope 6.3).
    const order = existing.reduce((max, n) => Math.max(max, n.Assigned_Order), 0) + 1;
    const { error } = await db.from("User_Proxy_Numbers").insert({
      User_ID: userId,
      Twilio_Number: number,
      Country_Code: country,
      Assigned_Order: order,
      Status: status,
    });
    if (error) {
      // Twilio_Number is globally unique: the same number can't serve two workers.
      if (error.code === "23505") console.error(`${number} is already assigned to another account.`);
      else throw new Error(error.message);
      return 1;
    }
    console.log(`Added ${number} as number ${order} (${country}, ${status}).`);
  }
  await show();
  return 0;
}

// Nothing calls process.exit(): on Windows, exiting while fetch's sockets are still open trips a
// libuv assertion, so we let the event loop drain instead.
main().then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    console.error(err.message);
    process.exitCode = 1;
  }
);
