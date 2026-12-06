import "server-only";
import { createClient } from "@supabase/supabase-js";

// Database adapter for the safety engine, using the service role (bypasses RLS; server only).
// Conditional updates run as a single UPDATE … WHERE, so concurrent jobs can't both win.

export function createAdminClient(env) {
  return createClient(env.supabaseUrl, env.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function check({ data, error }) {
  if (error) throw Object.assign(new Error(`Database error: ${error.message}`), { code: error.code });
  return data;
}

export function createSupabaseRepo(db) {
  const one = async (q) => check(await q.maybeSingle());
  const many = async (q) => check(await q) ?? [];
  const LIVE = ["SCHEDULED", "RUNNING"];

  return {
    // users
    getUser: (id) => one(db.from("User").select("*").eq("id", id)),
    findUserBySosTokenHash: (hash) => one(db.from("User").select("*").eq("SOS_Token_Hash", hash)),
    findUserByMobile: (e164) => one(db.from("User").select("*").eq("True_Mobile_Number", e164).limit(1)),
    setSosTokenHash: async (id, hash) => check(await db.from("User").update({ SOS_Token_Hash: hash }).eq("id", id)),

    // proxy numbers
    getProxyNumber: (id) => one(db.from("User_Proxy_Numbers").select("*").eq("id", id)),
    listProxyNumbers: (userId) => many(db.from("User_Proxy_Numbers").select("*").eq("User_ID", userId).order("Assigned_Order")),
    findProxyByNumber: (number) => one(db.from("User_Proxy_Numbers").select("*").eq("Twilio_Number", number)),

    // client tokens
    getClientToken: (id) => one(db.from("Trusted_Client_Token").select("*").eq("id", id)),

    // sessions
    async insertSession(row) {
      const res = await db.from("Active_Session").insert(row).select("*").single();
      if (res.error?.code === "23505" && /session_one_live_per_worker/.test(res.error.message)) {
        throw Object.assign(new Error("live session exists"), { code: "LIVE_SESSION_EXISTS" });
      }
      return check(res);
    },
    getSession: (id) => one(db.from("Active_Session").select("*").eq("id", id)),
    getLiveSession: (userId) => one(db.from("Active_Session").select("*").eq("Provider_ID", userId).in("Session_Status", LIVE)),
    getLiveSessionByProxy: (proxyId) =>
      one(db.from("Active_Session").select("*").eq("Proxy_Number_ID", proxyId).eq("Session_Status", "RUNNING").limit(1)),
    async updateSession(id, patch, guard = {}) {
      let q = db.from("Active_Session").update(patch).eq("id", id);
      if (guard.status) q = q.in("Session_Status", guard.status);
      for (const field of guard.nullFields ?? []) q = q.is(field, null);
      return one(q.select("*"));
    },
    listOverdueTimers: (cutoff) =>
      many(
        db.from("Active_Session").select("id").eq("Session_Status", "RUNNING").is("Stage1_Sent_At", null).lte("Timer_Ends_At", cutoff).limit(100)
      ),
    listOverdueGrace: (cutoff) =>
      many(
        db
          .from("Active_Session")
          .select("id")
          .eq("Session_Status", "RUNNING")
          .not("Stage1_Sent_At", "is", null)
          .is("Stage2_Sent_At", null)
          .lte("Grace_Ends_At", cutoff)
          .limit(100)
      ),

    // client phone vault
    insertVault: async (row) => check(await db.from("Client_Phone_Vault").insert(row)),
    findUnattachedVaultForClient: (clientId) =>
      one(db.from("Client_Phone_Vault").select("*").eq("Client_ID", clientId).is("Session_ID", null).order("Created_At", { ascending: false }).limit(1)),
    attachVaultToSession: async (vaultId, sessionId) =>
      check(await db.from("Client_Phone_Vault").update({ Session_ID: sessionId, Delete_After: null }).eq("id", vaultId)),
    getVaultForSession: (sessionId) => one(db.from("Client_Phone_Vault").select("*").eq("Session_ID", sessionId).limit(1)),
    deleteVaultForSession: async (sessionId) => check(await db.from("Client_Phone_Vault").delete().eq("Session_ID", sessionId)),
    setVaultDeleteAfterForSession: async (sessionId, when) =>
      check(await db.from("Client_Phone_Vault").update({ Delete_After: when }).eq("Session_ID", sessionId)),
    async purgeExpiredVault(nowIso) {
      const rows = check(await db.from("Client_Phone_Vault").delete().lte("Delete_After", nowIso).select("id"));
      return rows?.length ?? 0;
    },

    // Twilio records
    insertTwilioRecord: async (row) => check(await db.from("Twilio_Record").insert(row)),
    listTwilioRecords: (sessionId) => many(db.from("Twilio_Record").select("*").eq("Session_ID", sessionId)),
    setTwilioDeleteAfterForSession: async (sessionId, when) =>
      check(await db.from("Twilio_Record").update({ Delete_After: when }).eq("Session_ID", sessionId)),
    setTwilioRecordDeleteAfter: async (id, when) => check(await db.from("Twilio_Record").update({ Delete_After: when }).eq("id", id)),
    listExpiredTwilioRecords: (nowIso) => many(db.from("Twilio_Record").select("*").lte("Delete_After", nowIso).limit(200)),
    deleteTwilioRecord: async (id) => check(await db.from("Twilio_Record").delete().eq("id", id)),

    // alert log
    insertAlert: async (row) => check(await db.from("Alert_Log").insert(row).select("*").single()),
    updateAlert: async (id, patch) =>
      check(await db.from("Alert_Log").update({ ...patch, Updated_At: new Date().toISOString() }).eq("id", id)),
    getAlert: (id) => one(db.from("Alert_Log").select("*").eq("id", Number(id))),
    listRetryableAlerts: (nowIso, max) =>
      many(
        db
          .from("Alert_Log")
          .select("*")
          .eq("Result", "FAILED")
          .not("Next_Retry_At", "is", null)
          .lte("Next_Retry_At", nowIso)
          .lt("Attempts", max)
          .limit(50)
      ),
    findRecentAlert: (userId, event, sinceIso) =>
      one(db.from("Alert_Log").select("id").eq("Provider_ID", userId).eq("Event", event).gte("Created_At", sinceIso).limit(1)),
  };
}
