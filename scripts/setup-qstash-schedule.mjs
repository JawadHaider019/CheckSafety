#!/usr/bin/env node
// Creates (or re-points) the every-minute backup check in QStash — BACKEND_SETUP.md step 4.
//
//   node scripts/setup-qstash-schedule.mjs              # create or update
//   node scripts/setup-qstash-schedule.mjs --list        # show current schedules
//   node scripts/setup-qstash-schedule.mjs --delete      # remove it
//
// Reads APP_BASE_URL, QSTASH_URL and QSTASH_TOKEN from the environment, falling back to .env.local.
// QStash only accepts publicly resolvable https destinations, so this cannot be run against localhost.
import fs from "node:fs";
import path from "node:path";

const CRON = "* * * * *";
const JOB_PATH = "/api/jobs/tick";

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

// Returns an exit code. Nothing calls process.exit(): on Windows, exiting while fetch's
// sockets are still open trips a libuv assertion, so we let the event loop drain instead.
async function main() {
  const env = loadEnv();
  const base = (env.APP_BASE_URL ?? "").replace(/\/$/, "");
  const qstash = (env.QSTASH_URL ?? "https://qstash.upstash.io").replace(/\/$/, "");
  const token = env.QSTASH_TOKEN;

  if (!token) {
    console.error("QSTASH_TOKEN is not set. Add it to .env.local or the environment.");
    return 1;
  }
  const auth = { Authorization: `Bearer ${token}` };
  const mode = process.argv.includes("--delete") ? "delete" : process.argv.includes("--list") ? "list" : "create";

  const listSchedules = async () => {
    const res = await fetch(`${qstash}/v2/schedules`, { headers: auth });
    if (!res.ok) throw new Error(`QStash returned ${res.status}: ${await res.text()}`);
    return res.json();
  };

  const all = await listSchedules();
  const existing = all.filter((s) => String(s.destination ?? "").includes(JOB_PATH));

  if (mode === "list") {
    if (!all.length) console.log("No QStash schedules exist.");
    for (const s of all) {
      console.log(`${s.scheduleId}  cron="${s.cron}"  paused=${!!s.isPaused}  ->  ${s.destination}`);
    }
    return 0;
  }

  if (mode === "delete") {
    if (!existing.length) {
      console.log(`Nothing to delete: no schedule points at ${JOB_PATH}.`);
      return 0;
    }
    for (const s of existing) {
      const res = await fetch(`${qstash}/v2/schedules/${s.scheduleId}`, { method: "DELETE", headers: auth });
      console.log(res.ok ? `Deleted ${s.scheduleId}` : `Failed to delete ${s.scheduleId}: ${res.status}`);
    }
    return 0;
  }

  if (!base) {
    console.error("APP_BASE_URL is not set.");
    return 1;
  }
  if (!/^https:\/\//.test(base) || /^https:\/\/(localhost|127\.0\.0\.1)/.test(base)) {
    console.error(`APP_BASE_URL is "${base}".`);
    console.error("QStash can only call a public https URL, so run this against the deployed app, not localhost.");
    console.error(`Locally, trigger the backup check yourself:  curl -X POST ${base || "http://localhost:3000"}${JOB_PATH} -H "Authorization: Bearer $CRON_SECRET"`);
    return 1;
  }

  const destination = `${base}${JOB_PATH}`;
  for (const s of existing) {
    if (s.destination === destination && s.cron === CRON && !s.isPaused) {
      console.log(`Already set up: ${s.scheduleId} runs "${CRON}" against ${destination}.`);
      return 0;
    }
    await fetch(`${qstash}/v2/schedules/${s.scheduleId}`, { method: "DELETE", headers: auth });
    console.log(`Removed the old schedule ${s.scheduleId} (${s.destination}, "${s.cron}").`);
  }

  const res = await fetch(`${qstash}/v2/schedules/${destination}`, {
    method: "POST",
    headers: { ...auth, "Upstash-Cron": CRON, "Content-Type": "application/json" },
    body: JSON.stringify({ source: "setup-qstash-schedule" }),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`QStash refused the schedule (${res.status}): ${text}`);
    return 1;
  }
  let id = text;
  try {
    id = JSON.parse(text).scheduleId ?? text;
  } catch {}
  console.log(`Created schedule ${id}: "${CRON}" -> ${destination}`);
  console.log("The backup check now runs every minute. Confirm with --list, or in the Upstash console.");
  return 0;
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(err.message);
  process.exitCode = 1;
}
