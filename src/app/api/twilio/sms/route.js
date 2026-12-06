import { escapeXml, getRuntime, handle, json, twiml, verifyTwilio } from "@/lib/server/runtime";

// Incoming SMS on a proxy number (6.4): Safe Code, Duress Code or "SOS" from the worker; texts from their client.
export async function POST(request) {
  return handle(async () => {
    const params = await verifyTwilio(request);
    if (!params) return json({ error: "Invalid signature" }, 403);
    const reply = await getRuntime().engine.handleInboundSms({
      from: params.From,
      to: params.To,
      body: params.Body ?? "",
      messageSid: params.MessageSid,
    });
    return twiml(reply ? `<Message>${escapeXml(reply)}</Message>` : "");
  });
}
