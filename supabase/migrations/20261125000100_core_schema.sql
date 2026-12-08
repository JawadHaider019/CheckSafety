-- CheckSafe core schema (Developer Scope, section 4).
-- Field names for tables 1–4 match the client's original schema exactly, so they are quoted identifiers.
-- Extra fields that are not in the original schema are marked "extra:" with the reason.

-- Session limits. Keep in sync with src/lib/sessionRules.js.
-- Settled 2026-12-05: 15 min – 4 h, per the client's Design Fix List (the scope says 30 min). See sessionRules.js.

-- ---------------------------------------------------------------------------
-- Table 1: User (one row per auth user)
-- ---------------------------------------------------------------------------
create table public."User" (
  "id"                            uuid primary key references auth.users (id) on delete cascade,
  "True_Mobile_Number"            text,
  "Emergency_Peer_Contact"        text,
  "Proxy_Phone_Number"            text, -- kept from the original schema; proxy numbers live in "User_Proxy_Numbers"
  "Current_Subscription_Tier"     integer not null default 0 check ("Current_Subscription_Tier" between 0 and 3),
  "Available_Verification_Tokens" integer not null default 0 check ("Available_Verification_Tokens" >= 0),
  "Account_Billing_Status"        text not null default 'ACTIVE'
                                    check ("Account_Billing_Status" in ('ACTIVE', 'GRACE_PERIOD', 'PAUSED')),
  "Country_Code"                  text not null default 'GB'
                                    check ("Country_Code" in ('GB', 'US', 'CA', 'AU', 'NZ', 'DE', 'IE')),
  "Is_Agency_Admin"               text not null default 'no' check ("Is_Agency_Admin" in ('yes', 'no')),
  "Parent_Agency_ID"              uuid references public."User" (id) on delete set null,
  -- extra: SHA-256 of the worker's private SOS link token (5.4). The token itself is never stored.
  "SOS_Token_Hash"                text unique,
  "Created_At"                    timestamptz not null default now()
);
create index user_parent_agency_idx on public."User" ("Parent_Agency_ID");
create index user_true_mobile_idx on public."User" ("True_Mobile_Number");

-- ---------------------------------------------------------------------------
-- Table 8: User_Proxy_Numbers (created before Active_Session, which links to it)
-- ---------------------------------------------------------------------------
create table public."User_Proxy_Numbers" (
  "id"             uuid primary key default gen_random_uuid(),
  "User_ID"        uuid not null references public."User" (id) on delete cascade,
  "Twilio_Number"  text not null unique,
  "Country_Code"   text not null check ("Country_Code" in ('GB', 'US', 'CA', 'AU', 'NZ', 'DE', 'IE')),
  "Assigned_Order" integer not null check ("Assigned_Order" >= 1),
  "Status"         text not null default 'ACTIVE' check ("Status" in ('ACTIVE', 'RESERVED', 'RELEASED')),
  "Created_At"     timestamptz not null default now(),
  unique ("User_ID", "Assigned_Order")
);

-- ---------------------------------------------------------------------------
-- Table 2: Trusted_Client_Token (private vault)
-- ---------------------------------------------------------------------------
create table public."Trusted_Client_Token" (
  "id"                     uuid primary key default gen_random_uuid(),
  "Provider_ID"            uuid not null references public."User" (id) on delete cascade,
  "Client_Alias_Name"      text not null check (char_length("Client_Alias_Name") between 1 and 80),
  "Client_Phone_Hashed"    text,
  "SHA256_Fingerprint"     text,
  "Global_Verify_Status"   text not null default 'PENDING'
                             check ("Global_Verify_Status" in ('PENDING', 'ACTIVE', 'FLAGGED / HIGH RISK')),
  "Link_Used_Status"       text not null default 'UNUSED' check ("Link_Used_Status" in ('UNUSED', 'USED')),
  -- extra: SHA-256 of the single-use verify link token (5.5). Never exposed to the app.
  "Verify_Link_Token_Hash" text unique,
  "Created_At"             timestamptz not null default now()
);
create index tct_provider_idx on public."Trusted_Client_Token" ("Provider_ID");

-- ---------------------------------------------------------------------------
-- Table 3: Active_Session (safety timers)
-- ---------------------------------------------------------------------------
create table public."Active_Session" (
  "id"                      uuid primary key default gen_random_uuid(),
  "Provider_ID"             uuid not null references public."User" (id) on delete cascade,
  "Client_ID"               uuid references public."Trusted_Client_Token" (id) on delete set null,
  "Appointment_Address"     text not null check (char_length("Appointment_Address") between 1 and 500),
  "Countdown_Duration_Mins" integer not null check ("Countdown_Duration_Mins" between 15 and 240),
  "Session_Status"          text not null default 'SCHEDULED'
                              check ("Session_Status" in ('SCHEDULED', 'RUNNING', 'Closed Safely', 'DURESS', 'Expired Crisis')),
  -- Both code fields hold a salted scrypt hash, never the code itself.
  "Secret_Safe_Code"        text not null,
  "Silent_Duress_Code"      text not null,
  -- Proxy number used for this session (section 4, Table 8 note)
  "Proxy_Number_ID"         uuid references public."User_Proxy_Numbers" (id) on delete set null,
  -- Helper fields: scheduled job IDs so jobs can be cancelled
  "Timer_Job_ID"            text,
  "Grace_Job_ID"            text,
  -- extra: timestamps the safety engine and the every-minute backup check rely on
  "Started_At"              timestamptz,
  "Timer_Ends_At"           timestamptz,
  "Stage1_Sent_At"          timestamptz,
  "Grace_Ends_At"           timestamptz,
  "Stage2_Sent_At"          timestamptz,
  "Closed_At"               timestamptz,
  "Created_At"              timestamptz not null default now()
);
create index session_provider_idx on public."Active_Session" ("Provider_ID");
create index session_due_idx on public."Active_Session" ("Session_Status", "Timer_Ends_At");
create index session_proxy_idx on public."Active_Session" ("Proxy_Number_ID");
-- A worker can only have one live session at a time.
create unique index session_one_live_per_worker
  on public."Active_Session" ("Provider_ID")
  where "Session_Status" in ('SCHEDULED', 'RUNNING');

-- ---------------------------------------------------------------------------
-- Table 4: Global_Safety_Hash (internal red-flag list, server only)
-- ---------------------------------------------------------------------------
create table public."Global_Safety_Hash" (
  "id"                       uuid primary key default gen_random_uuid(),
  "Hashed_Identifier"        text not null unique,
  "Incident_Category"        text not null,
  "Permanent_Retention_Flag" boolean not null default false,
  "Flag_Count"               integer not null default 1 check ("Flag_Count" >= 1),
  "Created_At"               timestamptz not null default now(),
  "Updated_At"               timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Table 5: Client_Phone_Vault (encrypted client numbers, server only)
-- ---------------------------------------------------------------------------
create table public."Client_Phone_Vault" (
  "id"              uuid primary key default gen_random_uuid(),
  "Provider_ID"     uuid not null references public."User" (id) on delete cascade,
  "Client_ID"       uuid references public."Trusted_Client_Token" (id) on delete cascade,
  "Session_ID"      uuid references public."Active_Session" (id) on delete set null,
  -- AES-256-GCM ciphertext. The key lives only in server environment variables.
  "Encrypted_Phone" text not null,
  -- When set, the backup check deletes the row after this time (30 days after a crisis alert).
  "Delete_After"    timestamptz,
  "Created_At"      timestamptz not null default now()
);
create index vault_session_idx on public."Client_Phone_Vault" ("Session_ID");
create index vault_client_idx on public."Client_Phone_Vault" ("Client_ID");
create index vault_delete_after_idx on public."Client_Phone_Vault" ("Delete_After");

-- ---------------------------------------------------------------------------
-- Table 6: Alert_Log (every timer event and SMS, server only)
-- ---------------------------------------------------------------------------
create table public."Alert_Log" (
  "id"            bigint generated always as identity primary key,
  "Session_ID"    uuid references public."Active_Session" (id) on delete set null,
  "Provider_ID"   uuid references public."User" (id) on delete cascade,
  -- e.g. TIMER_STARTED, STAGE1_SMS, STAGE2_SMS, SAFE_CLOSE, SMS_COMMAND, BACKUP_CATCH
  "Event"         text not null,
  -- APP, SMS, SOS_LINK, SCHEDULER, BACKUP
  "Channel"       text not null,
  -- OK, QUEUED, SENT, DELIVERED, FAILED, IGNORED
  "Result"        text not null,
  -- WORKER or EMERGENCY_CONTACT. Phone numbers and message bodies are never logged.
  "Recipient"     text,
  "Attempts"      integer not null default 0,
  "Twilio_SID"    text,
  "Error"         text,
  "Next_Retry_At" timestamptz,
  "Created_At"    timestamptz not null default now(),
  "Updated_At"    timestamptz not null default now()
);
create index alert_session_idx on public."Alert_Log" ("Session_ID");
create index alert_retry_idx on public."Alert_Log" ("Result", "Next_Retry_At");
create index alert_twilio_sid_idx on public."Alert_Log" ("Twilio_SID");

-- ---------------------------------------------------------------------------
-- Table 7: App_Settings (single row, edited from the Owner Admin Panel)
-- All subscription, top-up and Hibernation prices are tax exclusive (Paddle Milestone 4).
-- ---------------------------------------------------------------------------
create table public."App_Settings" (
  "id"                      integer primary key default 1 check ("id" = 1),
  "core_price_gbp"          numeric(10, 2) not null default 29,
  "pro_price_gbp"           numeric(10, 2) not null default 59,
  "elite_price_gbp"         numeric(10, 2) not null default 119,
  "topup_5_price_gbp"       numeric(10, 2) not null default 16.99,
  "topup_15_price_gbp"      numeric(10, 2) not null default 49.99,
  "topup_50_price_gbp"      numeric(10, 2) not null default 164.99,
  "hibernation_1_price_gbp" numeric(10, 2) not null default 7,
  "hibernation_2_price_gbp" numeric(10, 2) not null default 12,
  "hibernation_5_price_gbp" numeric(10, 2) not null default 22,
  "agency_seat_price_gbp"   numeric(10, 2) not null default 45,
  "hero_headline"           text not null default 'Client verification & lone-worker safety, without storing personal data.',
  "hero_subheadline"        text not null default 'Verify clients before you attend, mask your personal mobile number, and run an automated cloud safety timer that alerts your emergency contact if you don''t check in.',
  "Updated_At"              timestamptz not null default now()
);
insert into public."App_Settings" ("id") values (1);

-- ---------------------------------------------------------------------------
-- extra: Twilio_Record — SIDs of masked calls/texts that involve a client, so they can be deleted
-- through the Twilio API on the same rules as the phone vault (section 4, zero-knowledge rules).
-- ---------------------------------------------------------------------------
create table public."Twilio_Record" (
  "id"           uuid primary key default gen_random_uuid(),
  "Session_ID"   uuid references public."Active_Session" (id) on delete set null,
  "Provider_ID"  uuid references public."User" (id) on delete cascade,
  "Kind"         text not null check ("Kind" in ('CALL', 'MESSAGE')),
  "Twilio_SID"   text not null unique,
  "Delete_After" timestamptz,
  "Created_At"   timestamptz not null default now()
);
create index twilio_record_session_idx on public."Twilio_Record" ("Session_ID");
create index twilio_record_delete_after_idx on public."Twilio_Record" ("Delete_After");

-- ---------------------------------------------------------------------------
-- Create the User row when someone signs up. Only these three fields are read from sign-up metadata;
-- everything else (tier, tokens, billing, admin flags) keeps its safe default.
-- ---------------------------------------------------------------------------
create function public.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  country text := upper(coalesce(meta ->> 'country_code', 'GB'));
begin
  if country not in ('GB', 'US', 'CA', 'AU', 'NZ', 'DE', 'IE') then
    country := 'GB';
  end if;
  insert into public."User" ("id", "True_Mobile_Number", "Emergency_Peer_Contact", "Country_Code")
  values (
    new.id,
    nullif(left(meta ->> 'true_mobile_number', 20), ''),
    nullif(left(meta ->> 'emergency_peer_contact', 20), ''),
    country
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_auth_user();
