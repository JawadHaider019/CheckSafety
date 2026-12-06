// In-memory stand-ins for the database, Twilio and the job scheduler, used by the safety engine tests.
// The memory repo enforces the same guarantees the Supabase repo relies on: conditional updates and
// one live session per worker.
import { randomUUID } from "node:crypto";

export function createClock(start = "2026-11-25T10:00:00Z") {
  let current = new Date(start).getTime();
  return {
    now: () => new Date(current),
    advance(ms) {
      current += ms;
    },
  };
}

export function createMemoryRepo(now = () => new Date()) {
  const db = { users: [], proxies: [], tokens: [], sessions: [], vault: [], twilio: [], alerts: [] };
  let alertSeq = 0;
  const copy = (o) => (o ? { ...o } : null);
  const ts = (v) => (v ? new Date(v).getTime() : NaN);
  const LIVE = ["SCHEDULED", "RUNNING"];

  return {
    db,
    // users
    getUser: async (id) => copy(db.users.find((u) => u.id === id)),
    findUserBySosTokenHash: async (h) => copy(db.users.find((u) => u.SOS_Token_Hash === h)),
    findUserByMobile: async (m) => copy(db.users.find((u) => u.True_Mobile_Number === m)),
    setSosTokenHash: async (id, h) => {
      db.users.find((u) => u.id === id).SOS_Token_Hash = h;
    },
    // proxy numbers
    getProxyNumber: async (id) => copy(db.proxies.find((p) => p.id === id)),
    listProxyNumbers: async (userId) => db.proxies.filter((p) => p.User_ID === userId).map(copy),
    findProxyByNumber: async (n) => copy(db.proxies.find((p) => p.Twilio_Number === n)),
    // client tokens
    getClientToken: async (id) => copy(db.tokens.find((c) => c.id === id)),
    // sessions
    async insertSession(row) {
      if (LIVE.includes(row.Session_Status) && db.sessions.some((s) => s.Provider_ID === row.Provider_ID && LIVE.includes(s.Session_Status))) {
        throw Object.assign(new Error("duplicate live session"), { code: "LIVE_SESSION_EXISTS" });
      }
      const s = { id: randomUUID(), Timer_Job_ID: null, Grace_Job_ID: null, Stage1_Sent_At: null, Grace_Ends_At: null, Stage2_Sent_At: null, Closed_At: null, ...row };
      db.sessions.push(s);
      return copy(s);
    },
    getSession: async (id) => copy(db.sessions.find((s) => s.id === id)),
    getLiveSession: async (userId) => copy(db.sessions.find((s) => s.Provider_ID === userId && LIVE.includes(s.Session_Status))),
    getLiveSessionByProxy: async (proxyId) => copy(db.sessions.find((s) => s.Proxy_Number_ID === proxyId && s.Session_Status === "RUNNING")),
    async updateSession(id, patch, guard = {}) {
      const s = db.sessions.find((x) => x.id === id);
      if (!s) return null;
      if (guard.status && !guard.status.includes(s.Session_Status)) return null;
      if (guard.nullFields && guard.nullFields.some((f) => s[f] != null)) return null;
      Object.assign(s, patch);
      return copy(s);
    },
    listOverdueTimers: async (cutoff) =>
      db.sessions.filter((s) => s.Session_Status === "RUNNING" && !s.Stage1_Sent_At && ts(s.Timer_Ends_At) <= ts(cutoff)).map(copy),
    listOverdueGrace: async (cutoff) =>
      db.sessions
        .filter((s) => s.Session_Status === "RUNNING" && s.Stage1_Sent_At && !s.Stage2_Sent_At && ts(s.Grace_Ends_At) <= ts(cutoff))
        .map(copy),
    // vault
    insertVault: async (row) => {
      db.vault.push({ id: randomUUID(), ...row });
    },
    findUnattachedVaultForClient: async (clientId) => copy(db.vault.find((v) => v.Client_ID === clientId && !v.Session_ID)),
    attachVaultToSession: async (vaultId, sessionId) => {
      const v = db.vault.find((x) => x.id === vaultId);
      v.Session_ID = sessionId;
      v.Delete_After = null;
    },
    getVaultForSession: async (sessionId) => copy(db.vault.find((v) => v.Session_ID === sessionId)),
    deleteVaultForSession: async (sessionId) => {
      db.vault = db.vault.filter((v) => v.Session_ID !== sessionId);
    },
    setVaultDeleteAfterForSession: async (sessionId, when) => {
      db.vault.filter((v) => v.Session_ID === sessionId).forEach((v) => (v.Delete_After = when));
    },
    async purgeExpiredVault(nowIso) {
      const before = db.vault.length;
      db.vault = db.vault.filter((v) => !(v.Delete_After && ts(v.Delete_After) <= ts(nowIso)));
      return before - db.vault.length;
    },
    // twilio records
    insertTwilioRecord: async (row) => {
      db.twilio.push({ id: randomUUID(), Delete_After: null, ...row });
    },
    listTwilioRecords: async (sessionId) => db.twilio.filter((r) => r.Session_ID === sessionId).map(copy),
    setTwilioDeleteAfterForSession: async (sessionId, when) => {
      db.twilio.filter((r) => r.Session_ID === sessionId).forEach((r) => (r.Delete_After = when));
    },
    setTwilioRecordDeleteAfter: async (id, when) => {
      const r = db.twilio.find((x) => x.id === id);
      if (r) r.Delete_After = when;
    },
    listExpiredTwilioRecords: async (nowIso) => db.twilio.filter((r) => r.Delete_After && ts(r.Delete_After) <= ts(nowIso)).map(copy),
    deleteTwilioRecord: async (id) => {
      db.twilio = db.twilio.filter((r) => r.id !== id);
    },
    // alert log
    async insertAlert(row) {
      const a = { id: ++alertSeq, Twilio_SID: null, Error: null, Next_Retry_At: null, Created_At: now().toISOString(), ...row };
      db.alerts.push(a);
      return copy(a);
    },
    updateAlert: async (id, patch) => {
      Object.assign(db.alerts.find((a) => a.id === id), patch);
    },
    getAlert: async (id) => copy(db.alerts.find((a) => a.id === Number(id))),
    listRetryableAlerts: async (nowIso, max) =>
      db.alerts.filter((a) => a.Result === "FAILED" && a.Next_Retry_At && ts(a.Next_Retry_At) <= ts(nowIso) && a.Attempts < max).map(copy),
    findRecentAlert: async (userId, event, sinceIso) =>
      copy(db.alerts.find((a) => a.Provider_ID === userId && a.Event === event && ts(a.Created_At) >= ts(sinceIso))),
  };
}

export function createFakeSms() {
  let seq = 0;
  const fake = {
    sent: [],
    deletedMessages: [],
    deletedCalls: [],
    failNext: 0,
    async send(msg) {
      if (fake.failNext > 0) {
        fake.failNext--;
        throw Object.assign(new Error("Twilio unavailable"), { code: "TWILIO_DOWN" });
      }
      const sid = `SM${++seq}`;
      fake.sent.push({ ...msg, sid });
      return { sid };
    },
    deleteMessage: async (sid) => void fake.deletedMessages.push(sid),
    deleteCall: async (sid) => void fake.deletedCalls.push(sid),
  };
  return fake;
}

export function createFakeScheduler() {
  let seq = 0;
  const fake = {
    jobs: [],
    cancelled: [],
    fail: false,
    async schedule(job) {
      if (fake.fail) throw new Error("scheduler down");
      const id = `job-${++seq}`;
      fake.jobs.push({ id, ...job });
      return id;
    },
    cancel: async (id) => void fake.cancelled.push(id),
  };
  return fake;
}
