import "server-only";

// Server-only configuration. Secrets are read from environment variables only (Developer Scope, working rules);
// they are never imported by browser code, logged, or returned in responses.
function read(name, { required = true } = {}) {
  const value = process.env[name];
  if (required && (!value || !value.trim())) {
    throw new Error(`Missing server environment variable ${name}. See .env.example.`);
  }
  return value?.trim() ?? "";
}

export function serverEnv() {
  return {
    appBaseUrl: read("APP_BASE_URL").replace(/\/$/, ""),
    supabaseUrl: read("NEXT_PUBLIC_SUPABASE_URL"),
    supabaseServiceRoleKey: read("SUPABASE_SERVICE_ROLE_KEY"),
    hmacKey: read("HMAC_SECRET_KEY"),
    vaultKey: read("VAULT_ENCRYPTION_KEY"),
    twilioAccountSid: read("TWILIO_ACCOUNT_SID", { required: false }),
    twilioAuthToken: read("TWILIO_AUTH_TOKEN", { required: false }),
    twilioMessagingServiceSid: read("TWILIO_MESSAGING_SERVICE_SID", { required: false }),
    qstashUrl: read("QSTASH_URL", { required: false }),
    qstashToken: read("QSTASH_TOKEN"),
    qstashCurrentSigningKey: read("QSTASH_CURRENT_SIGNING_KEY"),
    qstashNextSigningKey: read("QSTASH_NEXT_SIGNING_KEY"),
    cronSecret: read("CRON_SECRET", { required: false }),
    // Emails allowed into the Owner Admin Panel. Server-only, so the list never reaches the browser.
    adminEmails: read("ADMIN_EMAILS", { required: false })
      .split(",")
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean),
  };
}
