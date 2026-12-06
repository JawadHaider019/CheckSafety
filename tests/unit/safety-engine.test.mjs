// Safety engine tests, mapped to the Developer Scope acceptance checklist (sections 6.2, 6.4 and 8).
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createSafetyEngine, CRISIS_RETENTION_DAYS } from "../../src/lib/server/safetyEngine.js";
import { encryptVaultValue, hashClientPhone, sha256Hex } from "../../src/lib/server/crypto.js";
import { STAGE1_TEXT, CLOSED_CONFIRMATION_TEXT, SOS_CONFIRMATION_TEXT } from "../../src/lib/server/messages.js";
import { createClock, createFakeScheduler, createFakeSms, createMemoryRepo } from "../helpers/fakes.mjs";

const keys = { hmacKey: randomBytes(32).toString("hex"), vaultKey: randomBytes(32).toString("base64") };
const MIN = 60_000;
const WORKER_MOBILE = "+447700900001";
const CONTACT_MOBILE = "+447700900002";
const CLIENT_MOBILE = "+447700900555";
const PROXY = "+447700900100";

let repo, sms, scheduler, clock, engine, worker, proxy, client;

function setup() {
  clock = createClock();
  repo = createMemoryRepo(clock.now);
  sms = createFakeSms();
  scheduler = createFakeScheduler();
  engine = createSafetyEngine({ repo, sms, scheduler, keys, urls: { smsStatus: "https://app.test/api/twilio/status" }, now: clock.now });
  worker = {
    id: "worker-1",
    True_Mobile_Number: WORKER_MOBILE,
    Emergency_Peer_Contact: CONTACT_MOBILE,
    Current_Subscription_Tier: 2,
    Account_Billing_Status: "ACTIVE",
    Country_Code: "GB",
    SOS_Token_Hash: null,
  };
  repo.db.users.push(worker);
  proxy = { id: "proxy-1", User_ID: worker.id, Twilio_Number: PROXY, Country_Code: "GB", Assigned_Order: 1, Status: "ACTIVE" };
  repo.db.proxies.push(proxy);
  client = {
    id: "client-1",
    Provider_ID: worker.id,
    Client_Alias_Name: "Viewing J.M.",
    Client_Phone_Hashed: hashClientPhone(keys.hmacKey, CLIENT_MOBILE),
    Global_Verify_Status: "ACTIVE",
  };
  repo.db.tokens.push(client);
}
beforeEach(setup);

const start = (extra = {}) =>
  engine.startSession(worker.id, { address: "Flat 2, 1 High St", durationMins: 60, safeCode: "1111", duressCode: "9999", ...extra });
const sessionRow = (id) => repo.db.sessions.find((s) => s.id === id);
const stage2Sends = () => sms.sent.filter((m) => m.to === CONTACT_MOBILE);
const stage1Sends = () => sms.sent.filter((m) => m.body === STAGE1_TEXT);

// ---------------------------------------------------------------- starting sessions

test("start: stores code hashes (never the codes), schedules the timer and logs the event", async () => {
  const s = await start();
  const row = sessionRow(s.id);
  assert.equal(row.Session_Status, "RUNNING");
  assert.ok(!row.Secret_Safe_Code.includes("1111") && !row.Silent_Duress_Code.includes("9999"));
  assert.equal(scheduler.jobs[0].path, "/api/jobs/timer");
  assert.equal(scheduler.jobs[0].delaySeconds, 3600);
  assert.equal(row.Timer_Job_ID, scheduler.jobs[0].id);
  assert.equal(row.Proxy_Number_ID, proxy.id, "the only active number is used automatically");
  assert.ok(repo.db.alerts.some((a) => a.Event === "TIMER_STARTED"));
  assert.equal(s.Secret_Safe_Code, undefined, "the app never receives code hashes");
});

test("start: rejected in Hibernation, when paused, when invalid, and when a session is already running", async () => {
  worker.Current_Subscription_Tier = 0;
  await assert.rejects(start(), { status: 403 });
  worker.Current_Subscription_Tier = 1;
  worker.Account_Billing_Status = "PAUSED";
  await assert.rejects(start(), { status: 403 });
  worker.Account_Billing_Status = "GRACE_PERIOD"; // timers keep working during the grace period
  await assert.rejects(start({ duressCode: "1111" }), { status: 400 });
  await start();
  await assert.rejects(start(), { status: 409 });
});

test("start: with more than one number the worker must pick one, and only their own", async () => {
  repo.db.proxies.push({ id: "proxy-2", User_ID: worker.id, Twilio_Number: "+447700900101", Country_Code: "GB", Assigned_Order: 2, Status: "ACTIVE" });
  await assert.rejects(start(), { status: 400 });
  repo.db.proxies.push({ id: "proxy-x", User_ID: "someone-else", Twilio_Number: "+447700900199", Country_Code: "GB", Assigned_Order: 1, Status: "ACTIVE" });
  await assert.rejects(start({ proxyNumberId: "proxy-x" }), { status: 400 });
  const s = await start({ proxyNumberId: "proxy-2" });
  assert.equal(sessionRow(s.id).Proxy_Number_ID, "proxy-2");
});

test("Repeat Session: a matching number works; a different number requires a fresh ID check", async () => {
  await assert.rejects(start({ clientId: client.id, clientPhone: "07700 900556" }), /fresh ID check/);
  const s = await start({ clientId: client.id, clientPhone: "07700 900555" });
  const vault = repo.db.vault.find((v) => v.Session_ID === s.id);
  assert.ok(vault, "client number stored for masked calls");
  assert.ok(!vault.Encrypted_Phone.includes("900555"), "stored encrypted, never readable");
});

test("start: flagged or unverified clients are refused", async () => {
  client.Global_Verify_Status = "FLAGGED / HIGH RISK";
  await assert.rejects(start({ clientId: client.id, clientPhone: CLIENT_MOBILE }), { status: 403 });
  client.Global_Verify_Status = "PENDING";
  await assert.rejects(start({ clientId: client.id, clientPhone: CLIENT_MOBILE }), { status: 400 });
});

// ---------------------------------------------------------------- safe close, two-stage alerts, duress

test("Safe Code before the timer ends: Closed Safely, jobs cancelled, client number and Twilio logs deleted, no SMS", async () => {
  const s = await start({ clientId: client.id, clientPhone: CLIENT_MOBILE });
  await repo.insertTwilioRecord({ Session_ID: s.id, Provider_ID: worker.id, Kind: "CALL", Twilio_SID: "CA1" });
  assert.deepEqual(await engine.submitCode(worker.id, s.id, "1111"), { closed: true });
  assert.equal(sessionRow(s.id).Session_Status, "Closed Safely");
  assert.ok(scheduler.cancelled.includes(sessionRow(s.id).Timer_Job_ID));
  assert.equal(repo.db.vault.length, 0);
  assert.deepEqual(sms.deletedCalls, ["CA1"]);
  assert.equal(repo.db.twilio.length, 0);
  assert.equal(sms.sent.length, 0);
});

test("Timer ends: Stage 1 SMS to the worker only, exact text, from the session's masked number; 5-minute grace job", async () => {
  const s = await start();
  clock.advance(60 * MIN);
  assert.equal(await engine.handleTimerJob(s.id), "stage1");
  assert.equal(sms.sent.length, 1);
  assert.deepEqual([sms.sent[0].to, sms.sent[0].from, sms.sent[0].body], [WORKER_MOBILE, PROXY, STAGE1_TEXT]);
  const grace = scheduler.jobs.find((j) => j.path === "/api/jobs/grace");
  assert.equal(grace.delaySeconds, 300, "grace window is a scheduled job, not a wait");
  assert.equal(sessionRow(s.id).Grace_Job_ID, grace.id);
});

test("Safe Code during the grace window closes safely and no emergency SMS is sent", async () => {
  const s = await start();
  clock.advance(60 * MIN);
  await engine.handleTimerJob(s.id);
  clock.advance(3 * MIN);
  await engine.submitCode(worker.id, s.id, "1111");
  clock.advance(2 * MIN);
  assert.equal(await engine.handleGraceJob(s.id), "noop");
  assert.equal(stage2Sends().length, 0);
});

test("No Safe Code after the grace window: Stage 2 to the emergency contact with address and local instructions; Expired Crisis", async () => {
  const s = await start({ clientId: client.id, clientPhone: CLIENT_MOBILE });
  clock.advance(60 * MIN);
  await engine.handleTimerJob(s.id);
  clock.advance(5 * MIN);
  assert.equal(await engine.handleGraceJob(s.id), "stage2");
  const [alert] = stage2Sends();
  assert.match(alert.body, /Flat 2, 1 High St/);
  assert.match(alert.body, /999/);
  assert.equal(sessionRow(s.id).Session_Status, "Expired Crisis");
  const vault = repo.db.vault.find((v) => v.Session_ID === s.id);
  const days = (new Date(vault.Delete_After) - clock.now()) / 86_400_000;
  assert.equal(days, CRISIS_RETENTION_DAYS, "client number kept encrypted for 30 days after a crisis");
});

test("Duress Code at any moment: Stage 2 sent instantly, and the app response is identical to a safe close", async () => {
  const s = await start();
  clock.advance(5 * MIN);
  assert.deepEqual(await engine.submitCode(worker.id, s.id, "9999"), { closed: true });
  assert.equal(sessionRow(s.id).Session_Status, "DURESS");
  assert.equal(stage2Sends().length, 1);
  assert.equal(stage1Sends().length, 0, "no waiting for the timer");
  assert.ok(scheduler.cancelled.includes(sessionRow(s.id).Timer_Job_ID));
});

test("Duress Code during the grace window also alerts instantly", async () => {
  const s = await start();
  clock.advance(60 * MIN);
  await engine.handleTimerJob(s.id);
  clock.advance(1 * MIN);
  await engine.submitCode(worker.id, s.id, " 9999 ");
  assert.equal(stage2Sends().length, 1);
  assert.equal(sessionRow(s.id).Session_Status, "DURESS");
});

test("A wrong code changes nothing and sends nothing", async () => {
  const s = await start();
  assert.deepEqual(await engine.submitCode(worker.id, s.id, "0000"), { closed: false });
  assert.equal(sessionRow(s.id).Session_Status, "RUNNING");
  assert.equal(sms.sent.length, 0);
});

test("Only the owner can close their session", async () => {
  const s = await start();
  await assert.rejects(engine.submitCode("intruder", s.id, "1111"), { status: 404 });
});

test("Emergency SMS is sent exactly once even if the grace job, a retry and the backup check all fire", async () => {
  const s = await start();
  clock.advance(60 * MIN);
  await engine.handleTimerJob(s.id);
  await engine.handleTimerJob(s.id);
  clock.advance(6 * MIN);
  await Promise.all([engine.handleGraceJob(s.id), engine.handleGraceJob(s.id), engine.runBackupCheck()]);
  assert.equal(stage1Sends().length, 1);
  assert.equal(stage2Sends().length, 1);
});

test("A job that fires early does nothing", async () => {
  const s = await start();
  clock.advance(30 * MIN);
  assert.equal(await engine.handleTimerJob(s.id), "early");
  assert.equal(sms.sent.length, 0);
});

// ---------------------------------------------------------------- reliability

test("Backup check: catches a session whose timer job was never scheduled, then the missed grace window", async () => {
  scheduler.fail = true;
  const s = await start();
  assert.equal(sessionRow(s.id).Timer_Job_ID, null);
  clock.advance(61 * MIN);
  let summary = await engine.runBackupCheck();
  assert.equal(summary.stage1, 1);
  clock.advance(6 * MIN);
  summary = await engine.runBackupCheck();
  assert.equal(summary.stage2, 1);
  assert.equal(stage2Sends().length, 1);
  assert.ok(repo.db.alerts.some((a) => a.Channel === "BACKUP" && a.Event === "TIMER_EXPIRED"));
});

test("Failed SMS sends are logged and retried automatically", async () => {
  const s = await start();
  sms.failNext = 2;
  await engine.submitCode(worker.id, s.id, "9999");
  const alert = repo.db.alerts.find((a) => a.Event === "STAGE2_SMS");
  assert.equal(alert.Result, "FAILED");
  assert.ok(alert.Next_Retry_At);
  clock.advance(31_000);
  await engine.runBackupCheck(); // second attempt fails too
  clock.advance(61_000);
  await engine.runBackupCheck(); // third attempt succeeds
  assert.equal(alert.Result, "SENT");
  assert.equal(alert.Attempts, 3);
  assert.equal(stage2Sends().length, 1);
});

test("Twilio delivery failures are queued for retry; deliveries are recorded", async () => {
  const s = await start();
  await engine.submitCode(worker.id, s.id, "9999");
  const alert = repo.db.alerts.find((a) => a.Event === "STAGE2_SMS");
  await engine.handleSmsStatus(alert.id, "undelivered");
  assert.equal(alert.Result, "FAILED");
  clock.advance(31_000);
  await engine.runBackupCheck();
  assert.equal(alert.Result, "SENT");
  await engine.handleSmsStatus(alert.id, "delivered");
  assert.equal(alert.Result, "DELIVERED");
});

test("Phone vault and Twilio logs: kept 30 days after a crisis alert, then deleted automatically", async () => {
  const s = await start({ clientId: client.id, clientPhone: CLIENT_MOBILE });
  await repo.insertTwilioRecord({ Session_ID: s.id, Provider_ID: worker.id, Kind: "MESSAGE", Twilio_SID: "SMclient" });
  await engine.submitCode(worker.id, s.id, "9999");
  clock.advance(29 * 86_400_000);
  await engine.runBackupCheck();
  assert.equal(repo.db.vault.length, 1, "still kept on day 29");
  clock.advance(2 * 86_400_000);
  const summary = await engine.runBackupCheck();
  assert.equal(summary.vaultPurged, 1);
  assert.equal(repo.db.vault.length, 0);
  assert.ok(sms.deletedMessages.includes("SMclient"));
});

test("Extend adds 15 minutes and reschedules; not allowed once the warning has gone out", async () => {
  const s = await start();
  const before = new Date(sessionRow(s.id).Timer_Ends_At).getTime();
  const firstJob = sessionRow(s.id).Timer_Job_ID;
  await engine.extendSession(worker.id, s.id);
  assert.equal(new Date(sessionRow(s.id).Timer_Ends_At).getTime() - before, 15 * MIN);
  assert.ok(scheduler.cancelled.includes(firstJob));
  clock.advance(75 * MIN);
  await engine.handleTimerJob(s.id);
  await assert.rejects(engine.extendSession(worker.id, s.id), { status: 409 });
});

// ---------------------------------------------------------------- SOS link

test("SOS link works without login: sets the running session to DURESS and alerts instantly", async () => {
  const token = await engine.rotateSosToken(worker.id);
  assert.equal(worker.SOS_Token_Hash, sha256Hex(token), "only the hash is stored");
  const s = await start();
  await engine.triggerSosLink(token);
  assert.equal(sessionRow(s.id).Session_Status, "DURESS");
  assert.match(stage2Sends()[0].body, /1 High St/);
});

test("SOS link: unknown tokens are refused; with no running session it still alerts (no address), but not repeatedly", async () => {
  await assert.rejects(engine.triggerSosLink("not-a-real-token-at-all-xyz"), { status: 404 });
  const token = await engine.rotateSosToken(worker.id);
  await engine.triggerSosLink(token);
  await engine.triggerSosLink(token);
  assert.equal(stage2Sends().length, 1);
  assert.match(stage2Sends()[0].body, /No appointment address/);
  clock.advance(3 * MIN);
  await engine.triggerSosLink(token);
  assert.equal(stage2Sends().length, 2);
});

// ---------------------------------------------------------------- SMS fallback (6.4)

test("SMS fallback: Safe Code reply closes safely with a short confirmation", async () => {
  const s = await start();
  clock.advance(60 * MIN);
  await engine.handleTimerJob(s.id);
  const reply = await engine.handleInboundSms({ from: WORKER_MOBILE, to: PROXY, body: "1111" });
  assert.equal(reply, CLOSED_CONFIRMATION_TEXT);
  assert.equal(sessionRow(s.id).Session_Status, "Closed Safely");
});

test("SMS fallback: Duress Code reply alerts silently with a confirmation identical to a safe close", async () => {
  const s = await start();
  const reply = await engine.handleInboundSms({ from: WORKER_MOBILE, to: PROXY, body: "9999" });
  assert.equal(reply, CLOSED_CONFIRMATION_TEXT);
  assert.equal(sessionRow(s.id).Session_Status, "DURESS");
  assert.equal(stage2Sends().length, 1);
});

test('SMS fallback: "SOS" alerts instantly', async () => {
  const s = await start();
  assert.equal(await engine.handleInboundSms({ from: WORKER_MOBILE, to: PROXY, body: " sos " }), SOS_CONFIRMATION_TEXT);
  assert.equal(sessionRow(s.id).Session_Status, "DURESS");
  assert.equal(stage2Sends().length, 1);
});

test("SMS fallback: commands from other numbers are ignored", async () => {
  const s = await start();
  for (const body of ["1111", "9999", "SOS"]) {
    assert.equal(await engine.handleInboundSms({ from: "+447700900777", to: PROXY, body }), null);
  }
  assert.equal(sessionRow(s.id).Session_Status, "RUNNING");
  assert.equal(sms.sent.length, 0);
});

test("SMS fallback: commands are only accepted on the worker's own masked number and with a running session", async () => {
  repo.db.proxies.push({ id: "proxy-x", User_ID: "someone-else", Twilio_Number: "+447700900199", Country_Code: "GB", Assigned_Order: 1, Status: "ACTIVE" });
  assert.equal(await engine.handleInboundSms({ from: WORKER_MOBILE, to: PROXY, body: "SOS" }), null, "no session");
  const s = await start();
  assert.equal(await engine.handleInboundSms({ from: WORKER_MOBILE, to: "+447700900199", body: "SOS" }), null);
  assert.equal(sessionRow(s.id).Session_Status, "RUNNING");
});

test("SMS fallback: unrecognised worker texts get no reply and are not relayed to the client", async () => {
  await start({ clientId: client.id, clientPhone: CLIENT_MOBILE });
  assert.equal(await engine.handleInboundSms({ from: WORKER_MOBILE, to: PROXY, body: "9998" }), null);
  assert.equal(sms.sent.length, 0);
});

test("Masked texting: the verified client's texts reach the worker from the masked number and are tracked for deletion", async () => {
  const s = await start({ clientId: client.id, clientPhone: CLIENT_MOBILE });
  await engine.handleInboundSms({ from: CLIENT_MOBILE, to: PROXY, body: "Running 5 min late", messageSid: "SMin" });
  assert.deepEqual([sms.sent[0].to, sms.sent[0].from], [WORKER_MOBILE, PROXY]);
  assert.match(sms.sent[0].body, /Viewing J\.M\.: Running 5 min late/);
  assert.equal(repo.db.twilio.filter((r) => r.Session_ID === s.id).length, 2);
});

// ---------------------------------------------------------------- masked calls

test("Masked calls: worker → client and client → worker during a running session; strangers and closed sessions refused", async () => {
  const s = await start({ clientId: client.id, clientPhone: CLIENT_MOBILE });
  assert.deepEqual(await engine.handleInboundCall({ from: WORKER_MOBILE, to: PROXY, callSid: "CA1" }), {
    action: "dial",
    number: CLIENT_MOBILE,
    callerId: PROXY,
  });
  assert.deepEqual(await engine.handleInboundCall({ from: CLIENT_MOBILE, to: PROXY, callSid: "CA2" }), {
    action: "dial",
    number: WORKER_MOBILE,
    callerId: PROXY,
  });
  assert.equal((await engine.handleInboundCall({ from: "+447700900777", to: PROXY })).action, "reject");
  await engine.submitCode(worker.id, s.id, "1111");
  assert.equal((await engine.handleInboundCall({ from: WORKER_MOBILE, to: PROXY })).action, "reject");
  assert.deepEqual(sms.deletedCalls.sort(), ["CA1", "CA2"], "call logs deleted on a safe close");
});

test("Masked calls use a client number from the ID-check link when the worker doesn't re-enter it", async () => {
  repo.db.vault.push({ id: "v-link", Provider_ID: worker.id, Client_ID: client.id, Session_ID: null, Encrypted_Phone: encryptVaultValue(keys.vaultKey, CLIENT_MOBILE) });
  const s = await start({ clientId: client.id });
  assert.equal(repo.db.vault[0].Session_ID, s.id);
  assert.equal((await engine.handleInboundCall({ from: WORKER_MOBILE, to: PROXY })).number, CLIENT_MOBILE);
});
