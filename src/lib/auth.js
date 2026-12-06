"use client";
// Accounts (Developer Scope 5.2): Supabase Auth with email confirmation and password reset.
//
// Two modes, same API for the rest of the app:
//   * "supabase" — when NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY are set (real accounts).
//   * "demo"     — otherwise, so previews keep working before a Supabase project exists. Demo mode never
//                  talks to a server and is only ever used on preview builds without keys.
import { useSyncExternalStore } from "react";
import { createClient } from "@supabase/supabase-js";

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
export const AUTH_MODE = SUPABASE_URL && SUPABASE_ANON_KEY ? "supabase" : "demo";

export const DEMO_USER = { email: "user@gmail.com", password: "user" };
const DEMO_KEY = "cs-demo-session";

// ---------------------------------------------------------------- shared session store
// state: undefined = still loading, null = signed out, { id, email } = signed in
let state;
let recovery = false;
const listeners = new Set();

function setState(next) {
  const same = state === next || (state && next && state.id === next.id && state.email === next.email);
  if (same) return;
  state = next;
  listeners.forEach((l) => l());
}

let supabase;
export function getSupabase() {
  if (AUTH_MODE !== "supabase" || typeof window === "undefined") return null;
  if (!supabase) {
    supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, flowType: "pkce" },
    });
    supabase.auth.getSession().then(({ data }) => setState(toUser(data.session)));
    supabase.auth.onAuthStateChange((event, session) => {
      if (event === "PASSWORD_RECOVERY") recovery = true;
      setState(toUser(session));
    });
  }
  return supabase;
}

const toUser = (session) => (session?.user ? { id: session.user.id, email: session.user.email } : null);

function readDemo() {
  try {
    const raw = localStorage.getItem(DEMO_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function subscribe(cb) {
  listeners.add(cb);
  let onStorage;
  if (AUTH_MODE === "supabase") {
    getSupabase();
  } else {
    if (state === undefined) state = readDemo();
    onStorage = (e) => e.key === DEMO_KEY && setState(readDemo());
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(cb);
    if (onStorage) window.removeEventListener("storage", onStorage);
  };
}

function snapshot() {
  if (AUTH_MODE === "demo" && state === undefined && typeof window !== "undefined") state = readDemo();
  return state;
}

// ---------------------------------------------------------------- hooks and checks

export function useSession() {
  const user = useSyncExternalStore(subscribe, snapshot, () => undefined);
  if (user === undefined) return { status: "loading", user: null };
  return user ? { status: "in", user } : { status: "out", user: null };
}

export function useIsLoggedIn() {
  return useSession().status === "in";
}

export function isLoggedIn() {
  return !!snapshot();
}

export function safeNext(next, fallback = "/dashboard") {
  return next && next.startsWith("/") && !next.startsWith("//") ? next : fallback;
}

/** Access token for calls to our own API routes (sent as a Bearer token). */
export async function getAccessToken() {
  const client = getSupabase();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  return data.session?.access_token ?? null;
}

// ---------------------------------------------------------------- actions

function friendlyAuthError(error) {
  const msg = String(error?.message ?? "");
  if (/invalid login credentials/i.test(msg)) return "That email and password don't match an account.";
  if (/email not confirmed/i.test(msg)) return "Please confirm your email first. Check your inbox for the link.";
  if (/already registered|already exists/i.test(msg)) return "An account with this email already exists. Try signing in.";
  if (/password/i.test(msg) && /(short|least|weak)/i.test(msg)) return "Choose a stronger password (at least 8 characters).";
  if (/rate limit|too many/i.test(msg)) return "Too many attempts. Please wait a minute and try again.";
  return "Something went wrong. Please try again.";
}

/** Returns { ok: true } or { ok: false, error }. */
export async function signIn(email, password) {
  if (AUTH_MODE === "demo") {
    const ok = email.trim().toLowerCase() === DEMO_USER.email && password === DEMO_USER.password;
    if (!ok) return { ok: false, error: "That email and password don't match an account." };
    localStorage.setItem(DEMO_KEY, JSON.stringify({ id: "demo-user", email: DEMO_USER.email }));
    setState(readDemo());
    return { ok: true };
  }
  const { data, error } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password });
  if (error) return { ok: false, error: friendlyAuthError(error) };
  setState(toUser(data.session));
  return { ok: true };
}

/**
 * Creates an account. Contact numbers must already be in E.164 form.
 * Returns { ok, needsConfirmation, error }. With email confirmation on, there is no session until the link is clicked.
 */
export async function signUp({ email, password, mobile, emergencyContact, countryCode }) {
  if (AUTH_MODE === "demo") {
    localStorage.setItem(DEMO_KEY, JSON.stringify({ id: "demo-user", email: email.trim().toLowerCase() }));
    setState(readDemo());
    return { ok: true, needsConfirmation: false };
  }
  const { data, error } = await getSupabase().auth.signUp({
    email: email.trim(),
    password,
    options: {
      emailRedirectTo: `${window.location.origin}/login?confirmed=1`,
      data: { true_mobile_number: mobile, emergency_peer_contact: emergencyContact, country_code: countryCode },
    },
  });
  if (error) return { ok: false, error: friendlyAuthError(error) };
  if (data.session) setState(toUser(data.session));
  return { ok: true, needsConfirmation: !data.session };
}

export async function signOut() {
  if (AUTH_MODE === "demo") {
    localStorage.removeItem(DEMO_KEY);
    setState(null);
    return;
  }
  await getSupabase().auth.signOut();
  setState(null);
}

/** Always reports success, so the form doesn't reveal which emails have accounts. */
export async function requestPasswordReset(email) {
  if (AUTH_MODE === "supabase") {
    const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/update-password`,
    });
    if (error && /rate limit|too many/i.test(error.message)) return { ok: false, error: friendlyAuthError(error) };
  }
  return { ok: true };
}

/** For the page the reset email links to. */
export function isPasswordRecovery() {
  return recovery;
}

export async function updatePassword(password) {
  if (AUTH_MODE === "demo") return { ok: true };
  const { error } = await getSupabase().auth.updateUser({ password });
  if (error) return { ok: false, error: friendlyAuthError(error) };
  recovery = false;
  return { ok: true };
}
