"use client";
import { getAccessToken, getSupabase } from "@/lib/auth";

/** POST to one of our API routes as the signed-in user. Throws an Error with a user-facing message on failure. */
export async function apiPost(path, body = {}, { auth = true } = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth) {
    const token = await getAccessToken();
    if (!token) throw new Error("Please sign in again.");
    headers.Authorization = `Bearer ${token}`;
  }
  let res;
  try {
    res = await fetch(path, { method: "POST", headers, body: JSON.stringify(body), cache: "no-store" });
  } catch {
    throw new Error("No connection. Check your signal and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "Something went wrong. Please try again.");
  return data;
}

const SESSION_COLUMNS =
  "id,Session_Status,Appointment_Address,Countdown_Duration_Mins,Proxy_Number_ID,Client_ID,Started_At,Timer_Ends_At,Stage1_Sent_At,Grace_Ends_At";

/** Same shape whether it comes from the API (camelCase) or a table read (column names). */
export function toSessionView(s) {
  if (!s) return null;
  return {
    id: s.id,
    status: s.status ?? s.Session_Status,
    durationMins: s.durationMins ?? s.Countdown_Duration_Mins,
    timerEndsAt: s.timerEndsAt ?? s.Timer_Ends_At,
    stage1SentAt: s.stage1SentAt ?? s.Stage1_Sent_At,
    graceEndsAt: s.graceEndsAt ?? s.Grace_Ends_At,
  };
}

/** Everything the dashboard shows, read through RLS (each query only ever returns the user's own rows). */
export async function loadDashboard() {
  const sb = getSupabase();
  if (!sb) return null;
  const [user, numbers, clients, session] = await Promise.all([
    sb.from("User").select("Current_Subscription_Tier,Available_Verification_Tokens,Account_Billing_Status,Country_Code,Is_Agency_Admin").maybeSingle(),
    sb.from("User_Proxy_Numbers").select("id,Twilio_Number,Country_Code,Assigned_Order,Status").order("Assigned_Order"),
    sb
      .from("Trusted_Client_Token")
      .select("id,Client_Alias_Name,SHA256_Fingerprint,Global_Verify_Status,Link_Used_Status,Created_At")
      .order("Created_At", { ascending: false }),
    sb.from("Active_Session").select(SESSION_COLUMNS).eq("Session_Status", "RUNNING").maybeSingle(),
  ]);
  const failed = [user, numbers, clients, session].find((r) => r.error);
  if (failed) throw new Error("Couldn't load your dashboard. Pull to refresh or try again.");
  return { user: user.data, numbers: numbers.data ?? [], clients: clients.data ?? [], session: toSessionView(session.data) };
}

export async function loadSession(id) {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.from("Active_Session").select(SESSION_COLUMNS).eq("id", id).maybeSingle();
  if (error) throw new Error("Couldn't refresh the session.");
  return toSessionView(data);
}

/** The signed-in worker's Country_Code, for the in-app SOS page. Null when signed out or unavailable. */
export async function loadMyCountry() {
  const sb = getSupabase();
  if (!sb) return null;
  const { data, error } = await sb.from("User").select("Country_Code").maybeSingle();
  if (error) return null;
  return data?.Country_Code ?? null;
}
