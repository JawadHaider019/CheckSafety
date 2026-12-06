import { getRuntime, handle, json, requireUser } from "@/lib/server/runtime";

// Confirms the signed-in user is allowed into the Owner Admin Panel.
// The allowlist (ADMIN_EMAILS) is server-only: the browser learns nothing but yes or no,
// so the page can't be opened by editing client state.
export async function POST(request) {
  return handle(async () => {
    const user = await requireUser(request);
    const { env } = getRuntime();
    const email = String(user.email ?? "").trim().toLowerCase();
    // With no allowlist configured nobody gets in, so a missing env var can't open the panel up.
    if (!env.adminEmails.length || !env.adminEmails.includes(email)) {
      return json({ error: "This account doesn't have owner access." }, 403);
    }
    return json({ owner: true });
  });
}
