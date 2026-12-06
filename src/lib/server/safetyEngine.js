// Safety engine (Developer Scope 6.2 and 6.4). All timer, alert, code, SOS, SMS-fallback and masked-call logic.
//
// It never talks to Supabase, Twilio or the scheduler directly; it gets small adapters (`repo`, `sms`, `scheduler`)
// so every flow can be tested without real accounts. Every state change is a conditional update ("only if still
// RUNNING and Stage 2 not yet sent"), so the timer job, the backup check and a code arriving at the same moment can
// never double-send or cancel each other.
import { decryptVaultValue, encryptVaultValue, hashClientPhone, hashCode, randomToken, sha256Hex, verifyCode } from "./crypto.js";
import { toE164 } from "../phone.js";
import { CLOSED_CONFIRMATION_TEXT, SOS_CONFIRMATION_TEXT, STAGE1_TEXT, stage2Text } from "./messages.js";
import { EXTEND_STEP_MINS, GRACE_WINDOW_SECS, MAX_SESSION_MINS, normalizeCode, validateSessionInput } from "../sessionRules.js";

export const CRISIS_RETENTION_DAYS = 30;
export const MAX_SEND_ATTEMPTS = 6;
const RETRY_BACKOFF_SECS = [30, 60, 120, 300, 600];
// A scheduled job may be a few seconds early or late; the backup check waits this long before stepping in.
const JOB_TOLERANCE_MS = 30_000;
const SOS_REPEAT_WINDOW_MS = 2 * 60_000;

export class EngineError extends Error {
  constructor(status, publicMessage) {
    super(publicMessage);
    this.status = status;
    this.publicMessage = publicMessage;
  }
}

export function createSafetyEngine({ repo, sms, scheduler, keys, urls, now = () => new Date(), log = () => {} }) {
  const at = (ms) => new Date(now().getTime() + ms);
  const iso = (d) => (d instanceof Date ? d.toISOString() : d);
  const t = (value) => (value ? new Date(value).getTime() : NaN);

  // ------------------------------------------------------------------ helpers

  async function logEvent(session, event, channel, result = "OK", extra = {}) {
    try {
      await repo.insertAlert({
        Session_ID: session?.id ?? null,
        Provider_ID: session?.Provider_ID ?? extra.providerId ?? null,
        Event: event,
        Channel: channel,
        Result: result,
        Attempts: 0,
        Error: extra.error ?? null,
      });
    } catch (err) {
      log("alert-log-write-failed", { event, error: err.message });
    }
  }

  async function cancelJobs(session) {
    for (const id of [session.Timer_Job_ID, session.Grace_Job_ID]) {
      if (!id) continue;
      try {
        await scheduler.cancel(id);
      } catch (err) {
        // Not fatal: the job finds the session closed and does nothing.
        log("job-cancel-failed", { error: err.message });
      }
    }
  }

  function senderFor(proxy) {
    return proxy?.Twilio_Number ?? null; // null → the SMS adapter uses the default sender (Messaging Service)
  }

  function alertBody(alert, session, user) {
    if (alert.Event === "STAGE1_SMS") return STAGE1_TEXT;
    const reason = session?.Session_Status === "Expired Crisis" ? "EXPIRED" : "DURESS";
    return stage2Text({ reason, address: session?.Appointment_Address ?? null, countryCode: user.Country_Code });
  }

  function alertRecipient(alert, user) {
    return alert.Recipient === "WORKER" ? user.True_Mobile_Number : user.Emergency_Peer_Contact;
  }

  async function attemptSend(alert) {
    const user = await repo.getUser(alert.Provider_ID);
    const session = alert.Session_ID ? await repo.getSession(alert.Session_ID) : null;
    const proxy = session?.Proxy_Number_ID ? await repo.getProxyNumber(session.Proxy_Number_ID) : null;
    const to = user && toE164(alertRecipient(alert, user), user.Country_Code);
    const attempts = (alert.Attempts ?? 0) + 1;
    if (!to) {
      await repo.updateAlert(alert.id, { Result: "FAILED", Attempts: attempts, Error: "NO_RECIPIENT_NUMBER", Next_Retry_At: null });
      log("alert-no-recipient", { alertId: alert.id, event: alert.Event });
      return false;
    }
    try {
      const { sid } = await sms.send({
        to,
        from: senderFor(proxy),
        body: alertBody(alert, session, user),
        statusCallback: `${urls.smsStatus}?alert=${alert.id}`,
      });
      await repo.updateAlert(alert.id, { Result: "SENT", Attempts: attempts, Twilio_SID: sid, Error: null, Next_Retry_At: null });
      return true;
    } catch (err) {
      const retry = attempts < MAX_SEND_ATTEMPTS;
      await repo.updateAlert(alert.id, {
        Result: "FAILED",
        Attempts: attempts,
        Error: String(err.code ?? err.message ?? "SEND_FAILED").slice(0, 200),
        Next_Retry_At: retry ? iso(at(RETRY_BACKOFF_SECS[Math.min(attempts - 1, RETRY_BACKOFF_SECS.length - 1)] * 1000)) : null,
      });
      log("alert-send-failed", { alertId: alert.id, attempts, retry });
      return false;
    }
  }

  async function sendAlert({ session, userId, stage, channel }) {
    const alert = await repo.insertAlert({
      Session_ID: session?.id ?? null,
      Provider_ID: userId,
      Event: stage === 1 ? "STAGE1_SMS" : "STAGE2_SMS",
      Channel: channel,
      Result: "QUEUED",
      Recipient: stage === 1 ? "WORKER" : "EMERGENCY_CONTACT",
      Attempts: 0,
    });
    return attemptSend(alert);
  }

  async function purgeTwilioRecords(records) {
    for (const rec of records) {
      try {
        if (rec.Kind === "CALL") await sms.deleteCall(rec.Twilio_SID);
        else await sms.deleteMessage(rec.Twilio_SID);
        await repo.deleteTwilioRecord(rec.id);
      } catch (err) {
        // Keep the row with Delete_After = now so the backup check retries the deletion.
        await repo.setTwilioRecordDeleteAfter(rec.id, iso(now()));
        log("twilio-delete-failed", { error: err.message });
      }
    }
  }

  /** Duress Code, SOS or an expired grace window: alert the emergency contact once, then keep client data 30 days. */
  async function escalate(session, { status, event, channel }) {
    const stamp = iso(now());
    const updated = await repo.updateSession(
      session.id,
      { Session_Status: status, Stage2_Sent_At: stamp, Closed_At: stamp },
      { status: ["RUNNING"], nullFields: ["Stage2_Sent_At"] }
    );
    if (!updated) return false; // already closed or already escalated
    await cancelJobs(updated);
    const deleteAfter = iso(at(CRISIS_RETENTION_DAYS * 86_400_000));
    await repo.setVaultDeleteAfterForSession(updated.id, deleteAfter);
    await repo.setTwilioDeleteAfterForSession(updated.id, deleteAfter);
    await logEvent(updated, event, channel);
    await sendAlert({ session: updated, userId: updated.Provider_ID, stage: 2, channel });
    return true;
  }

  async function closeSafely(session, channel) {
    const updated = await repo.updateSession(
      session.id,
      { Session_Status: "Closed Safely", Closed_At: iso(now()) },
      { status: ["RUNNING"] }
    );
    if (!updated) return false;
    await cancelJobs(updated);
    await repo.deleteVaultForSession(updated.id);
    await purgeTwilioRecords(await repo.listTwilioRecords(updated.id));
    await logEvent(updated, "SAFE_CLOSE", channel);
    return true;
  }

  /** Returns "SAFE", "DURESS" or "INVALID". Both hashes are always checked so timing doesn't reveal which matched. */
  async function matchCode(session, code) {
    const [isDuress, isSafe] = await Promise.all([
      verifyCode(code, session.Silent_Duress_Code),
      verifyCode(code, session.Secret_Safe_Code),
    ]);
    return isDuress ? "DURESS" : isSafe ? "SAFE" : "INVALID";
  }

  async function ownedRunningSession(userId, sessionId) {
    const session = await repo.getSession(sessionId);
    if (!session || session.Provider_ID !== userId) throw new EngineError(404, "Session not found.");
    return session;
  }

  async function scheduleTimer(session, endsAt) {
    try {
      const delay = Math.max(1, Math.ceil((t(endsAt) - now().getTime()) / 1000));
      return await scheduler.schedule({ path: "/api/jobs/timer", body: { sessionId: session.id }, delaySeconds: delay });
    } catch (err) {
      // The every-minute backup check still fires the alert from Timer_Ends_At.
      log("timer-schedule-failed", { error: err.message });
      await logEvent(session, "TIMER_SCHEDULE_FAILED", "SCHEDULER", "FAILED", { error: err.message });
      return null;
    }
  }

  // ------------------------------------------------------------------ app actions

  async function startSession(userId, input) {
    const problem = validateSessionInput(input);
    if (problem) throw new EngineError(400, problem);

    const user = await repo.getUser(userId);
    if (!user) throw new EngineError(404, "Account not found.");
    if (user.Account_Billing_Status === "PAUSED") throw new EngineError(403, "Your account is paused. Update your payment details to start sessions.");
    if (user.Current_Subscription_Tier === 0) throw new EngineError(403, "Safety timers are paused in Hibernation Mode.");
    if (await repo.getLiveSession(userId)) throw new EngineError(409, "You already have a session running.");

    // Proxy number for this session (6.2 step 1): the one picked, or the only active one.
    const numbers = (await repo.listProxyNumbers(userId)).filter((n) => n.Status === "ACTIVE" && n.Country_Code === user.Country_Code);
    let proxy = null;
    if (input.proxyNumberId) {
      proxy = numbers.find((n) => n.id === input.proxyNumberId);
      if (!proxy) throw new EngineError(400, "Choose one of your active masked numbers.");
    } else if (numbers.length === 1) {
      proxy = numbers[0];
    } else if (numbers.length > 1) {
      throw new EngineError(400, "Choose which masked number to use for this session.");
    }

    // Client for masked calls: a verified Trusted Client. Repeat sessions re-enter the number, which must match the hash.
    let client = null;
    let vaultCipher = null;
    let existingVault = null;
    if (input.clientId) {
      client = await repo.getClientToken(input.clientId);
      if (!client || client.Provider_ID !== userId) throw new EngineError(404, "Client not found.");
      if (client.Global_Verify_Status === "FLAGGED / HIGH RISK") throw new EngineError(403, "This client is flagged as high risk.");
      if (client.Global_Verify_Status !== "ACTIVE") throw new EngineError(400, "This client hasn't completed their ID check yet.");
      if (input.clientPhone) {
        const e164 = toE164(input.clientPhone, user.Country_Code);
        if (!e164 || hashClientPhone(keys.hmacKey, e164) !== client.Client_Phone_Hashed) {
          throw new EngineError(409, "That number doesn't match this client. A fresh ID check is needed.");
        }
        vaultCipher = encryptVaultValue(keys.vaultKey, e164);
      } else {
        existingVault = await repo.findUnattachedVaultForClient(client.id);
        if (proxy && !existingVault) throw new EngineError(400, "Re-enter the client's phone number to connect the masked line.");
      }
    }

    const startedAt = now();
    const endsAt = new Date(startedAt.getTime() + Number(input.durationMins) * 60_000);
    let session;
    try {
      session = await repo.insertSession({
        Provider_ID: userId,
        Client_ID: client?.id ?? null,
        Appointment_Address: String(input.address).trim(),
        Countdown_Duration_Mins: Number(input.durationMins),
        Session_Status: "RUNNING",
        Secret_Safe_Code: await hashCode(input.safeCode),
        Silent_Duress_Code: await hashCode(input.duressCode),
        Proxy_Number_ID: proxy?.id ?? null,
        Started_At: iso(startedAt),
        Timer_Ends_At: iso(endsAt),
      });
    } catch (err) {
      if (err.code === "LIVE_SESSION_EXISTS") throw new EngineError(409, "You already have a session running.");
      throw err;
    }

    if (vaultCipher) {
      await repo.insertVault({ Provider_ID: userId, Client_ID: client.id, Session_ID: session.id, Encrypted_Phone: vaultCipher, Delete_After: null });
    } else if (existingVault) {
      await repo.attachVaultToSession(existingVault.id, session.id);
    }

    const jobId = await scheduleTimer(session, endsAt);
    if (jobId) session = (await repo.updateSession(session.id, { Timer_Job_ID: jobId }, { status: ["RUNNING"] })) ?? session;
    await logEvent(session, "TIMER_STARTED", "APP");
    return publicSession(session);
  }

  async function extendSession(userId, sessionId) {
    const session = await ownedRunningSession(userId, sessionId);
    if (session.Session_Status !== "RUNNING" || session.Stage1_Sent_At) {
      throw new EngineError(409, "This session can't be extended now. Enter your Safe Code.");
    }
    const base = Math.max(now().getTime(), t(session.Timer_Ends_At));
    const endsAt = new Date(Math.min(base + EXTEND_STEP_MINS * 60_000, now().getTime() + MAX_SESSION_MINS * 60_000));
    const updated = await repo.updateSession(
      session.id,
      { Timer_Ends_At: iso(endsAt) },
      { status: ["RUNNING"], nullFields: ["Stage1_Sent_At"] }
    );
    if (!updated) throw new EngineError(409, "This session can't be extended now. Enter your Safe Code.");
    if (session.Timer_Job_ID) {
      try {
        await scheduler.cancel(session.Timer_Job_ID);
      } catch (err) {
        log("job-cancel-failed", { error: err.message }); // the old job will see the later end time and do nothing
      }
    }
    const jobId = await scheduleTimer(updated, endsAt);
    const final = (await repo.updateSession(session.id, { Timer_Job_ID: jobId }, { status: ["RUNNING"] })) ?? updated;
    await logEvent(final, "TIMER_EXTENDED", "APP");
    return publicSession(final);
  }

  /** App code entry. Safe and Duress return the same result, so the screen looks identical (silent duress). */
  async function submitCode(userId, sessionId, code) {
    const session = await ownedRunningSession(userId, sessionId);
    if (session.Session_Status !== "RUNNING") throw new EngineError(409, "This session is no longer running.");
    const outcome = await matchCode(session, code);
    if (outcome === "INVALID") {
      await logEvent(session, "CODE_REJECTED", "APP", "IGNORED");
      return { closed: false };
    }
    if (outcome === "DURESS") {
      await escalate(session, { status: "DURESS", event: "DURESS_CODE", channel: "APP" });
    } else {
      await closeSafely(session, "APP");
    }
    return { closed: true };
  }

  async function rotateSosToken(userId) {
    const token = randomToken(32);
    await repo.setSosTokenHash(userId, sha256Hex(token));
    return token;
  }

  /** Private SOS link (5.4): no login. Sets the live session to DURESS and alerts immediately. */
  async function triggerSosLink(token) {
    if (typeof token !== "string" || token.length < 20) throw new EngineError(404, "Link not recognised.");
    const user = await repo.findUserBySosTokenHash(sha256Hex(token));
    if (!user) throw new EngineError(404, "Link not recognised.");
    return triggerSos(user, "SOS_LINK");
  }

  async function triggerSos(user, channel) {
    const session = await repo.getLiveSession(user.id);
    if (session && session.Session_Status === "RUNNING") {
      await escalate(session, { status: "DURESS", event: "SOS", channel });
      return { alerted: true };
    }
    // No running session: still alert the emergency contact (without an address), but not repeatedly.
    const recent = await repo.findRecentAlert(user.id, "STAGE2_SMS", iso(new Date(now().getTime() - SOS_REPEAT_WINDOW_MS)));
    if (!recent) {
      await logEvent(null, "SOS_NO_SESSION", channel, "OK", { providerId: user.id });
      await sendAlert({ session: null, userId: user.id, stage: 2, channel });
    }
    return { alerted: true };
  }

  // ------------------------------------------------------------------ scheduled jobs and backup check

  async function handleTimerJob(sessionId, channel = "SCHEDULER") {
    const session = await repo.getSession(sessionId);
    if (!session || session.Session_Status !== "RUNNING" || session.Stage1_Sent_At) return "noop";
    if (now().getTime() < t(session.Timer_Ends_At) - JOB_TOLERANCE_MS) return "early";
    const claimed = await repo.updateSession(
      session.id,
      { Stage1_Sent_At: iso(now()), Grace_Ends_At: iso(at(GRACE_WINDOW_SECS * 1000)) },
      { status: ["RUNNING"], nullFields: ["Stage1_Sent_At"] }
    );
    if (!claimed) return "noop";
    await logEvent(claimed, "TIMER_EXPIRED", channel);
    await sendAlert({ session: claimed, userId: claimed.Provider_ID, stage: 1, channel });
    try {
      const graceJob = await scheduler.schedule({
        path: "/api/jobs/grace",
        body: { sessionId: claimed.id },
        delaySeconds: GRACE_WINDOW_SECS,
      });
      await repo.updateSession(claimed.id, { Grace_Job_ID: graceJob }, { status: ["RUNNING"] });
    } catch (err) {
      log("grace-schedule-failed", { error: err.message });
      await logEvent(claimed, "GRACE_SCHEDULE_FAILED", "SCHEDULER", "FAILED", { error: err.message });
    }
    return "stage1";
  }

  async function handleGraceJob(sessionId, channel = "SCHEDULER") {
    const session = await repo.getSession(sessionId);
    if (!session || session.Session_Status !== "RUNNING" || !session.Stage1_Sent_At || session.Stage2_Sent_At) return "noop";
    if (now().getTime() < t(session.Grace_Ends_At) - JOB_TOLERANCE_MS) return "early";
    const done = await escalate(session, { status: "Expired Crisis", event: "GRACE_EXPIRED", channel });
    return done ? "stage2" : "noop";
  }

  /** Runs every minute (6.2 step 8). Catches overdue sessions, retries failed SMS, deletes expired client data. */
  async function runBackupCheck() {
    const cutoff = iso(new Date(now().getTime() - JOB_TOLERANCE_MS));
    const summary = { stage1: 0, stage2: 0, retried: 0, vaultPurged: 0, twilioPurged: 0 };

    for (const s of await repo.listOverdueTimers(cutoff)) {
      if ((await handleTimerJob(s.id, "BACKUP")) === "stage1") summary.stage1++;
    }
    for (const s of await repo.listOverdueGrace(cutoff)) {
      if ((await handleGraceJob(s.id, "BACKUP")) === "stage2") summary.stage2++;
    }
    for (const alert of await repo.listRetryableAlerts(iso(now()), MAX_SEND_ATTEMPTS)) {
      await attemptSend(alert);
      summary.retried++;
    }
    summary.vaultPurged = await repo.purgeExpiredVault(iso(now()));
    const expired = await repo.listExpiredTwilioRecords(iso(now()));
    await purgeTwilioRecords(expired);
    summary.twilioPurged = expired.length;
    return summary;
  }

  /** Twilio delivery status for an alert SMS. Failed or undelivered sends are queued for retry. */
  async function handleSmsStatus(alertId, status) {
    const alert = await repo.getAlert(alertId);
    if (!alert) return;
    if (status === "delivered") {
      await repo.updateAlert(alert.id, { Result: "DELIVERED" });
    } else if (status === "failed" || status === "undelivered") {
      const retry = (alert.Attempts ?? 0) < MAX_SEND_ATTEMPTS;
      await repo.updateAlert(alert.id, {
        Result: "FAILED",
        Error: `TWILIO_${status.toUpperCase()}`,
        Next_Retry_At: retry ? iso(at(RETRY_BACKOFF_SECS[0] * 1000)) : null,
      });
    }
  }

  // ------------------------------------------------------------------ SMS fallback and masked calls

  /** Incoming SMS on a proxy number (6.4). Returns the reply text, or null for no reply. */
  async function handleInboundSms({ from, to, body, messageSid }) {
    const sender = toE164(from, "GB");
    const proxy = await repo.findProxyByNumber(to);
    const worker = sender ? await repo.findUserByMobile(sender) : null;

    if (worker) {
      const session = await repo.getLiveSession(worker.id);
      // Commands only from the registered mobile, matched to their running session, on one of their own numbers.
      if (!session || session.Session_Status !== "RUNNING" || (proxy && proxy.User_ID !== worker.id)) {
        await logEvent(null, "SMS_COMMAND_NO_SESSION", "SMS", "IGNORED", { providerId: worker.id });
        return null;
      }
      if (normalizeCode(body) === "SOS") {
        await escalate(session, { status: "DURESS", event: "SMS_COMMAND_SOS", channel: "SMS" });
        return SOS_CONFIRMATION_TEXT;
      }
      const outcome = await matchCode(session, body);
      if (outcome === "DURESS") {
        await escalate(session, { status: "DURESS", event: "SMS_COMMAND_DURESS", channel: "SMS" });
        return CLOSED_CONFIRMATION_TEXT; // must look exactly like a safe close
      }
      if (outcome === "SAFE") {
        await closeSafely(session, "SMS");
        return CLOSED_CONFIRMATION_TEXT;
      }
      // Unrecognised text from the worker is not relayed to the client (it could be a mistyped Duress Code).
      await logEvent(session, "SMS_COMMAND_UNRECOGNISED", "SMS", "IGNORED");
      return null;
    }

    // Not the worker: relay a text from the session's verified client to the worker through the proxy number.
    if (!proxy || !sender) return null;
    const session = await repo.getLiveSessionByProxy(proxy.id);
    if (!session || !session.Client_ID) return null;
    const client = await repo.getClientToken(session.Client_ID);
    if (!client || hashClientPhone(keys.hmacKey, sender) !== client.Client_Phone_Hashed) return null;
    const owner = await repo.getUser(session.Provider_ID);
    if (messageSid) await repo.insertTwilioRecord({ Session_ID: session.id, Provider_ID: session.Provider_ID, Kind: "MESSAGE", Twilio_SID: messageSid });
    const { sid } = await sms.send({
      to: owner.True_Mobile_Number,
      from: proxy.Twilio_Number,
      body: `${client.Client_Alias_Name}: ${String(body ?? "").slice(0, 1200)}`,
    });
    await repo.insertTwilioRecord({ Session_ID: session.id, Provider_ID: session.Provider_ID, Kind: "MESSAGE", Twilio_SID: sid });
    return null;
  }

  /** Incoming call on a proxy number: connect worker ↔ client during a running session, otherwise refuse. */
  async function handleInboundCall({ from, to, callSid }) {
    const reject = { action: "reject" };
    const proxy = await repo.findProxyByNumber(to);
    const caller = toE164(from, "GB");
    if (!proxy || proxy.Status !== "ACTIVE" || !caller) return reject;
    const session = await repo.getLiveSessionByProxy(proxy.id);
    if (!session || session.Session_Status !== "RUNNING" || !session.Client_ID) return reject;
    const worker = await repo.getUser(session.Provider_ID);
    if (!worker || worker.Current_Subscription_Tier === 0) return reject;

    let dialTo = null;
    if (caller === worker.True_Mobile_Number) {
      const vault = await repo.getVaultForSession(session.id);
      if (!vault) return reject;
      dialTo = decryptVaultValue(keys.vaultKey, vault.Encrypted_Phone);
    } else {
      const client = await repo.getClientToken(session.Client_ID);
      if (client && hashClientPhone(keys.hmacKey, caller) === client.Client_Phone_Hashed) dialTo = worker.True_Mobile_Number;
    }
    if (!dialTo) return reject;
    if (callSid) await repo.insertTwilioRecord({ Session_ID: session.id, Provider_ID: session.Provider_ID, Kind: "CALL", Twilio_SID: callSid });
    return { action: "dial", number: dialTo, callerId: proxy.Twilio_Number };
  }

  return {
    startSession,
    extendSession,
    submitCode,
    rotateSosToken,
    triggerSosLink,
    triggerSos,
    handleTimerJob,
    handleGraceJob,
    runBackupCheck,
    handleSmsStatus,
    handleInboundSms,
    handleInboundCall,
  };
}

/** What the app is allowed to see about a session (never code hashes or job IDs). */
export function publicSession(s) {
  return {
    id: s.id,
    status: s.Session_Status,
    address: s.Appointment_Address,
    durationMins: s.Countdown_Duration_Mins,
    proxyNumberId: s.Proxy_Number_ID,
    clientId: s.Client_ID,
    startedAt: s.Started_At,
    timerEndsAt: s.Timer_Ends_At,
    stage1SentAt: s.Stage1_Sent_At,
    graceEndsAt: s.Grace_Ends_At,
  };
}
