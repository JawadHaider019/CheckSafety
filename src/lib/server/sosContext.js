import "server-only";
import { emergencyFor } from "../countries.js";
import { sha256Hex } from "./crypto.js";
import { getRuntime } from "./runtime.js";

// The no-login SOS page (scope 5.4) has no session to read a country from, so it used to show 999 to
// everyone. The private link token identifies the worker, so we resolve their Country_Code here and the
// page shows the right emergency number — the same one the Stage 2 SMS already uses.
//
// Only "Country_Code" is ever selected: whoever holds the token can already raise an alert, so learning
// the country tells them nothing more. An unknown or malformed token quietly falls back to GB, so this
// never becomes a way to tell a valid token from an invalid one.

/** Emergency number and instruction for the worker a private SOS token belongs to. Never throws. */
export async function sosEmergencyForToken(token) {
  if (typeof token !== "string" || token.length < 20) return emergencyFor("GB");
  try {
    const { db } = getRuntime();
    const { data } = await db
      .from("User")
      .select("Country_Code")
      .eq("SOS_Token_Hash", sha256Hex(token))
      .maybeSingle();
    return emergencyFor(data?.Country_Code);
  } catch {
    // Demo/preview builds have no Supabase keys, so serverEnv() throws. The page still works.
    return emergencyFor("GB");
  }
}
