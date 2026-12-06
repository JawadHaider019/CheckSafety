import { escapeXml, getRuntime, handle, json, twiml, verifyTwilio } from "@/lib/server/runtime";

// Incoming call on a proxy number: connect worker and client through the masked number.
export async function POST(request) {
  return handle(async () => {
    const params = await verifyTwilio(request);
    if (!params) return json({ error: "Invalid signature" }, 403);
    const result = await getRuntime().engine.handleInboundCall({ from: params.From, to: params.To, callSid: params.CallSid });
    if (result.action !== "dial") return twiml("<Say>This number is not available.</Say><Hangup/>");
    return twiml(`<Dial callerId="${escapeXml(result.callerId)}"><Number>${escapeXml(result.number)}</Number></Dial>`);
  });
}
