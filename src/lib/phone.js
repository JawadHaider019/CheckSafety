// Converts what people type into E.164 (+447700900123) so hashes match and Twilio accepts the number.
const DIAL_CODES = { GB: "44", IE: "353", US: "1", CA: "1", AU: "61", NZ: "64", DE: "49" };

/** Returns the E.164 number, or null if it can't be a valid phone number. */
export function toE164(input, countryCode = "GB") {
  if (input == null) return null;
  let s = String(input).trim();
  if (!s) return null;
  s = s.replace(/[\s().\- ]/g, "");
  if (s.startsWith("00")) s = `+${s.slice(2)}`;

  let digits;
  if (s.startsWith("+")) {
    digits = s.slice(1);
  } else {
    const dial = DIAL_CODES[String(countryCode).toUpperCase()];
    if (!dial) return null;
    if (!/^\d+$/.test(s)) return null;
    if (dial === "1") {
      // North America: 10-digit national numbers, optionally with a leading 1.
      digits = s.length === 11 && s.startsWith("1") ? s : `1${s}`;
    } else {
      // GB, IE, AU, NZ, DE: drop the national trunk prefix 0.
      digits = `${dial}${s.replace(/^0/, "")}`;
    }
  }
  if (!/^[1-9]\d{7,14}$/.test(digits)) return null;
  return `+${digits}`;
}
