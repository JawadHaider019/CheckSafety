import { getRuntime, handle, json, requireUser } from "@/lib/server/runtime";

// Safe Code or Duress Code. The response is identical for both (silent duress).
export async function POST(request, { params }) {
  return handle(async () => {
    const user = await requireUser(request);
    const { id } = await params;
    const { code } = await request.json().catch(() => ({}));
    const result = await getRuntime().engine.submitCode(user.id, id, String(code ?? ""));
    return json(result);
  });
}
