import { getRuntime, handle, json, requireUser } from "@/lib/server/runtime";

export async function POST(request, { params }) {
  return handle(async () => {
    const user = await requireUser(request);
    const { id } = await params;
    return json({ session: await getRuntime().engine.extendSession(user.id, id) });
  });
}
