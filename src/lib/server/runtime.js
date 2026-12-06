import "server-only";
import { timingSafeEqual } from "node:crypto";
import { serverEnv } from "./env.js";
import { createAdminClient, createSupabaseRepo } from "./supabaseRepo.js";
import { createQStashScheduler, createTwilioSms, isValidQStashRequest, isValidTwilioRequest } from "./providers.js";
import { createSafetyEngine, EngineError } from "./safetyEngine.js";

// Wires the safety engine to the real providers, and shared helpers for route handlers.

let cached;
export function getRuntime() {
  if (cached) return cached;
  const env = serverEnv();
  const db = createAdminClient(env);
  const engine = createSafetyEngine({
    repo: createSupabaseRepo(db),
    sms: createTwilioSms(env),
    scheduler: createQStashScheduler(env),
    keys: { hmacKey: env.hmacKey, vaultKey: env.vaultKey },
    urls: { smsStatus: `${env.appBaseUrl}/api/twilio/status` },
    log: (event, details) => console.warn(`[safety] ${event}`, details ?? ""),
  });
  cached = { env, db, engine };
  return cached;
}

export const json = (body, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** The signed-in user, from the Supabase access token the browser sends as a Bearer token. */
export async function requireUser(request) {
  const header = request.headers.get("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) throw new EngineError(401, "Please sign in again.");
  const { db } = getRuntime();
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) throw new EngineError(401, "Please sign in again.");
  return data.user;
}

/** Turns engine errors into clean JSON; anything unexpected becomes a generic 500 (details stay in server logs). */
export async function handle(fn) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof EngineError) return json({ error: err.publicMessage }, err.status);
    console.error("[api] unexpected error", err);
    return json({ error: "Something went wrong. Please try again." }, 500);
  }
}

/** The public URL the provider signed: APP_BASE_URL + path + query (the request URL can differ behind proxies). */
export function publicUrl(request) {
  const { env } = getRuntime();
  const url = new URL(request.url);
  return `${env.appBaseUrl}${url.pathname}${url.search}`;
}

export async function verifyTwilio(request) {
  const { env } = getRuntime();
  const raw = await request.text();
  const params = Object.fromEntries(new URLSearchParams(raw));
  const ok = isValidTwilioRequest(env, { signature: request.headers.get("x-twilio-signature"), url: publicUrl(request), params });
  return ok ? params : null;
}

/** Scheduled jobs: a valid QStash signature, or (for a Vercel Cron backup) the CRON_SECRET bearer token. */
export async function verifyJob(request) {
  const { env } = getRuntime();
  const raw = await request.text();
  const qstashSig = request.headers.get("upstash-signature");
  if (qstashSig) {
    return (await isValidQStashRequest(env, { signature: qstashSig, body: raw, url: publicUrl(request) })) ? safeJson(raw) : null;
  }
  const auth = request.headers.get("authorization") ?? "";
  if (env.cronSecret && auth.startsWith("Bearer ") && safeEqual(auth.slice(7), env.cronSecret)) return safeJson(raw);
  return null;
}

function safeJson(raw) {
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function safeEqual(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const twiml = (xml) => new Response(`<?xml version="1.0" encoding="UTF-8"?><Response>${xml}</Response>`, {
  headers: { "Content-Type": "text/xml", "Cache-Control": "no-store" },
});

export const escapeXml = (s) =>
  String(s).replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]);
