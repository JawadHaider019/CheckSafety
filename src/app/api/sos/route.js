import { getRuntime, handle, json, requireUser } from "@/lib/server/runtime";

// SOS from inside the app (signed in). The no-login version is /api/sos/[token].
export async function POST(request) {
  return handle(async () => {
    const user = await requireUser(request);
    await getRuntime().engine.triggerSos({ id: user.id }, "APP");
    return json({ ok: true });
  });
}
