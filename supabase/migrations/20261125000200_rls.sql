-- CheckSafe row-level security (Developer Scope, section 4 "Privacy rules").
--
-- Model:
--   * RLS is on for every table.
--   * Supabase grants anon/authenticated full table rights by default, so everything is revoked first and
--     only the columns the app needs are granted back.
--   * All writes that affect safety, billing or client data go through the server (service role), never the app.

alter table public."User"                 enable row level security;
alter table public."User_Proxy_Numbers"   enable row level security;
alter table public."Trusted_Client_Token" enable row level security;
alter table public."Active_Session"       enable row level security;
alter table public."Global_Safety_Hash"   enable row level security;
alter table public."Client_Phone_Vault"   enable row level security;
alter table public."Alert_Log"            enable row level security;
alter table public."App_Settings"         enable row level security;
alter table public."Twilio_Record"        enable row level security;

revoke all on
  public."User", public."User_Proxy_Numbers", public."Trusted_Client_Token", public."Active_Session",
  public."Global_Safety_Hash", public."Client_Phone_Vault", public."Alert_Log", public."App_Settings",
  public."Twilio_Record"
from anon, authenticated;

revoke all on sequence public."Alert_Log_id_seq" from anon, authenticated;
revoke execute on function public.handle_new_auth_user() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- User: each user sees only their own record. They may edit their own contact numbers;
-- tier, tokens, billing status, country and agency fields are server-only.
-- ---------------------------------------------------------------------------
grant select (
  "id", "True_Mobile_Number", "Emergency_Peer_Contact", "Proxy_Phone_Number", "Current_Subscription_Tier",
  "Available_Verification_Tokens", "Account_Billing_Status", "Country_Code", "Is_Agency_Admin",
  "Parent_Agency_ID", "Created_At"
) on public."User" to authenticated;
grant update ("True_Mobile_Number", "Emergency_Peer_Contact") on public."User" to authenticated;

create policy user_select_own on public."User"
  for select to authenticated using ("id" = (select auth.uid()));
create policy user_update_own on public."User"
  for update to authenticated using ("id" = (select auth.uid())) with check ("id" = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- User_Proxy_Numbers: read own numbers (for the session number picker). Assignment is server-only.
-- ---------------------------------------------------------------------------
grant select on public."User_Proxy_Numbers" to authenticated;
create policy proxy_select_own on public."User_Proxy_Numbers"
  for select to authenticated using ("User_ID" = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Trusted_Client_Token: owner only. The owner can rename their own alias; everything else is server-only.
-- ---------------------------------------------------------------------------
grant select (
  "id", "Provider_ID", "Client_Alias_Name", "Client_Phone_Hashed", "SHA256_Fingerprint",
  "Global_Verify_Status", "Link_Used_Status", "Created_At"
) on public."Trusted_Client_Token" to authenticated;
grant update ("Client_Alias_Name") on public."Trusted_Client_Token" to authenticated;

create policy tct_select_own on public."Trusted_Client_Token"
  for select to authenticated using ("Provider_ID" = (select auth.uid()));
create policy tct_update_own on public."Trusted_Client_Token"
  for update to authenticated
  using ("Provider_ID" = (select auth.uid())) with check ("Provider_ID" = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Active_Session: owner only, read-only. Code hashes and job IDs are never readable from the app.
-- Starting, closing and escalating sessions go through the server so jobs and alerts stay consistent.
-- ---------------------------------------------------------------------------
grant select (
  "id", "Provider_ID", "Client_ID", "Appointment_Address", "Countdown_Duration_Mins", "Session_Status",
  "Proxy_Number_ID", "Started_At", "Timer_Ends_At", "Stage1_Sent_At", "Grace_Ends_At", "Stage2_Sent_At",
  "Closed_At", "Created_At"
) on public."Active_Session" to authenticated;

create policy session_select_own on public."Active_Session"
  for select to authenticated using ("Provider_ID" = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- App_Settings: public read (landing page prices and text). Writes are server-only (Owner Admin Panel).
-- ---------------------------------------------------------------------------
grant select on public."App_Settings" to anon, authenticated;
create policy settings_public_read on public."App_Settings"
  for select to anon, authenticated using (true);

-- ---------------------------------------------------------------------------
-- Global_Safety_Hash, Client_Phone_Vault, Alert_Log, Twilio_Record:
-- no grants and no policies, so the app has no access at all. Only the server (service role) can use them.
-- ---------------------------------------------------------------------------

-- Agency admins: there is deliberately no policy that grants access to other users' rows.
-- Seat management (milestone 5) runs on the server and returns seat data only, never sessions or vaults.

-- Ensure Supabase's server-only service_role retains full access after revoking from anon/authenticated.
grant all on
  public."User", public."User_Proxy_Numbers", public."Trusted_Client_Token", public."Active_Session",
  public."Global_Safety_Hash", public."Client_Phone_Vault", public."Alert_Log", public."App_Settings",
  public."Twilio_Record"
to service_role;
grant all on sequence public."Alert_Log_id_seq" to service_role;
