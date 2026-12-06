// Shared by the dashboard (browser) and the safety engine (server). Keep in sync with the
// "Countdown_Duration_Mins" check constraint in supabase/migrations.
//
// Settled 2026-12-05: 15 min – 4 h. The Developer Scope says 30 min, but the client's later Design Fix
// List asked for 15, and the later instruction wins. Deviation from scope 4 (Table 3) / 5.3, flagged to Ahmad.
// If it ever goes back to 30, change it here and in the migration's CHECK constraint together.
export const MIN_SESSION_MINS = 15;
export const MAX_SESSION_MINS = 240;
export const GRACE_WINDOW_SECS = 5 * 60;
export const EXTEND_STEP_MINS = 15;
export const MAX_CODE_LENGTH = 12;
export const MIN_CODE_LENGTH = 4;

/** Returns an error message, or null when the session settings are valid. */
export function validateSessionInput({ address, durationMins, safeCode, duressCode }) {
  if (!address || !String(address).trim()) return "Enter the appointment address.";
  if (String(address).trim().length > 500) return "The address is too long.";
  const mins = Number(durationMins);
  if (!Number.isInteger(mins) || mins < MIN_SESSION_MINS || mins > MAX_SESSION_MINS) {
    return `Duration must be between ${MIN_SESSION_MINS} minutes and ${MAX_SESSION_MINS / 60} hours.`;
  }
  const safe = normalizeCode(safeCode);
  const duress = normalizeCode(duressCode);
  if (!safe || !duress) return "Set both a Safe Code and a Silent Duress Code.";
  for (const code of [safe, duress]) {
    if (code.length < MIN_CODE_LENGTH || code.length > MAX_CODE_LENGTH) {
      return `Codes must be ${MIN_CODE_LENGTH}–${MAX_CODE_LENGTH} characters.`;
    }
    if (code === "SOS") return "“SOS” is reserved. Choose a different code.";
  }
  if (safe === duress) return "Safe Code and Duress Code must be different.";
  return null;
}

/** Codes are compared case-insensitively with surrounding spaces ignored, so SMS replies match app entry. */
export function normalizeCode(code) {
  return String(code ?? "").trim().toUpperCase();
}
