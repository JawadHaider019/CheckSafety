import { getRuntime, handle, json, verifyTwilio } from "@/lib/server/runtime";

// Delivery status for alert SMS. Failed or undelivered alerts are queued for an automatic retry.
export async function POST(request) {
  return handle(async () => {
    const params = await verifyTwilio(request);
    if (!params) return json({ error: "Invalid signature" }, 403);
    // "Alert_Log"."id" is a bigint, so anything else would throw in the lookup and return a 500 —
    // and Twilio retries 5xx, turning one malformed callback into a retry loop. Ignore it instead.
    const alertId = new URL(request.url).searchParams.get("alert");
    if (alertId && /^\d{1,18}$/.test(alertId)) await getRuntime().engine.handleSmsStatus(alertId, params.MessageStatus);
    return new Response(null, { status: 204 });
  });
}
