import { getRuntime, handle, json, requireUser } from "@/lib/server/runtime";

// Start a safety session (6.2). Body: { address, durationMins, safeCode, duressCode, proxyNumberId?, clientId?, clientPhone? }
export async function POST(request) {
  return handle(async () => {
    const user = await requireUser(request);
    const body = await request.json().catch(() => ({}));
    const session = await getRuntime().engine.startSession(user.id, {
      address: body.address,
      durationMins: Number(body.durationMins),
      safeCode: body.safeCode,
      duressCode: body.duressCode,
      proxyNumberId: body.proxyNumberId || null,
      clientId: body.clientId || null,
      clientPhone: body.clientPhone || null,
    });
    return json({ session }, 201);
  });
}
