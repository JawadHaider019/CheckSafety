import { getRuntime, handle, json, verifyJob } from "@/lib/server/runtime";

// Scheduled timer job. Only accepted with a valid QStash signature.
export async function POST(request) {
  return handle(async () => {
    const body = await verifyJob(request);
    if (!body) return json({ error: "Invalid signature" }, 401);
    if (!body.sessionId) return json({ error: "Missing sessionId" }, 400);
    return json({ result: await getRuntime().engine.handleTimerJob(String(body.sessionId)) });
  });
}
