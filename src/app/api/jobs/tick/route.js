import { getRuntime, handle, json, verifyJob } from "@/lib/server/runtime";

// Every-minute backup check (6.2 step 8): overdue timers and grace windows, SMS retries, data deletion.
// Called by a QStash schedule (signed) or Vercel Cron (CRON_SECRET bearer token).
async function run(request) {
  return handle(async () => {
    if (!(await verifyJob(request))) return json({ error: "Invalid signature" }, 401);
    return json(await getRuntime().engine.runBackupCheck());
  });
}

export const POST = run;
export const GET = run;
