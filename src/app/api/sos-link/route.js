import { getRuntime, handle, json, requireUser } from "@/lib/server/runtime";

// Creates (or replaces) the worker's private SOS link. The token is shown once; only its hash is stored.
export async function POST(request) {
  return handle(async () => {
    const user = await requireUser(request);
    const { engine, env } = getRuntime();
    const token = await engine.rotateSosToken(user.id);
    return json({ url: `${env.appBaseUrl}/sos/${token}` });
  });
}
