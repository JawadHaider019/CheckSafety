// SMS wording. Stage 1 is the exact text from the Developer Scope (6.2 step 4).
// Stage 2, the confirmations and the local emergency instructions are PLACEHOLDERS until the
// client-approved wording arrives (scope 9.5). Change them here only.
import { SUPPORTED_COUNTRIES } from "../countries.js";

export const STAGE1_TEXT =
  "⚠️ Vigilant Alert: Your session timer has expired. You have 5 minutes to enter your Safe Code before emergency contacts are alerted.";
// TODO(scope 6.2): a "Reply with your Safe Code" line will be added once the wording is confirmed.

/** Same text for a Safe Code and a Duress Code, so a duress close looks exactly like a safe one (6.4 step 3). */
export const CLOSED_CONFIRMATION_TEXT = "CheckSafe: Your session is closed. Stay safe.";

export const SOS_CONFIRMATION_TEXT = "CheckSafe: SOS received. Your emergency contact has been alerted.";

export function emergencyInstruction(countryCode) {
  const c = SUPPORTED_COUNTRIES[countryCode] || SUPPORTED_COUNTRIES.GB;
  return c.emergencyInstruction || `Call ${c.emergencyNumber} for the emergency services.`;
}

/**
 * Stage 2 emergency SMS (placeholder wording).
 * reason: "EXPIRED" (no Safe Code after the grace window), "DURESS" (Duress Code or SOS).
 */
export function stage2Text({ reason, address, countryCode }) {
  const lead =
    reason === "EXPIRED"
      ? "CheckSafe EMERGENCY: a lone worker who lists you as their emergency contact has not checked in safely from an appointment."
      : "CheckSafe EMERGENCY: a lone worker who lists you as their emergency contact has raised an alarm during an appointment.";
  const where = address ? `Appointment address: ${address}.` : "No appointment address was recorded.";
  return `${lead} ${where} ${emergencyInstruction(countryCode)}`;
}
