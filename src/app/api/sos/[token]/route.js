import { getRuntime, handle, json } from "@/lib/server/runtime";

// One-tap SOS (5.4). No login: the private token in the link identifies the worker.
// POST only, so link previews and prefetching can never trigger an alert.
export async function POST(_request, { params }) {
  return handle(async () => {
    const { token } = await params;
    await getRuntime().engine.triggerSosLink(token);
    return json({ ok: true });
  });
}
