# CheckSafe backend setup (milestones 1–2)

Sandbox / test accounts only during the build. Everything runs on **our** accounts until handover.

## 1. Supabase (London)

1. Create a project in **London (eu-west-2)**.
2. Run the migrations in order, in the SQL editor or with the Supabase CLI (`supabase db push`):
   - `supabase/migrations/20261125000100_core_schema.sql` — the 8 tables, plus `Twilio_Record`
   - `supabase/migrations/20261125000200_rls.sql` — privacy rules
3. **Authentication → Providers → Email**: enable **Confirm email**.
4. **Authentication → URL configuration**: set the Site URL to the app URL and add these redirect URLs:
   - `<APP_BASE_URL>/login?confirmed=1`
   - `<APP_BASE_URL>/update-password`
5. **Authentication → SMTP**: connect the email service (e.g. Resend). Supabase's built-in sender is rate-limited and only suitable for early testing.

New accounts start on tier 0 (Hibernation), which can't start safety timers. Until billing is connected (milestone 5), set `Current_Subscription_Tier` to 1–3 by hand for test accounts.

## 2. Environment variables

Copy `.env.example` to `.env.local` locally, and set the same values in the Vercel project. Generate the two crypto keys:

```sh
openssl rand -hex 32      # HMAC_SECRET_KEY
openssl rand -base64 32   # VAULT_ENCRYPTION_KEY
```

Changing `VAULT_ENCRYPTION_KEY` makes stored client numbers unreadable, and changing `HMAC_SECRET_KEY` breaks Repeat Session matching. Treat both as permanent.

## 3. Twilio

For each proxy number, and for the Messaging Service used for alerts:

| Setting | URL (HTTP POST) |
|---|---|
| A message comes in | `<APP_BASE_URL>/api/twilio/sms` |
| A call comes in | `<APP_BASE_URL>/api/twilio/voice` |

Proxy numbers are added to `User_Proxy_Numbers` by hand until billing assigns them (milestone 5):

```sh
npm run seed:proxy -- --email worker@example.com --list
npm run seed:proxy -- --email worker@example.com --number +447700900100
npm run seed:proxy -- --email worker@example.com --release +447700900100
```

Numbers are stored in E.164 format. `Assigned_Order` 1 is the primary — the one kept after a failed renewal (scope 6.3). The script writes the row only; buying the number in Twilio and pointing its webhooks at the URLs above is the Twilio-side half, and the session picker only offers numbers whose `Country_Code` matches the worker.

Every webhook checks the `X-Twilio-Signature` header against `APP_BASE_URL`, so `APP_BASE_URL` must be the exact public URL Twilio calls.

## 4. QStash (timers and the every-minute backup check)

Timer and grace-window jobs are created automatically. The every-minute backup check has to be created once, after the app is deployed to a public URL:

```sh
npm run setup:qstash            # create or re-point it (reads APP_BASE_URL and QSTASH_TOKEN)
npm run setup:qstash -- --list  # show what exists
```

It is safe to run again; it re-points the schedule if `APP_BASE_URL` changes. The same thing can be done by hand in the Upstash console (**QStash → Schedules**) with destination `<APP_BASE_URL>/api/jobs/tick` and cron `* * * * *`.

**QStash only calls public https URLs.** Against `http://localhost:3000` it rejects every job with a 400, so while developing locally no timer job is ever scheduled (`Timer_Job_ID` stays null) and nothing fires on its own. The engine is built for this — the backup check catches any session whose job never ran — but locally you have to trigger it yourself:

```sh
curl -X POST http://localhost:3000/api/jobs/tick -H "Authorization: Bearer $CRON_SECRET"
```

`vercel.json` also registers a Vercel Cron job on `/api/jobs/tick` as a second, independent trigger. Vercel sends `Authorization: Bearer <CRON_SECRET>` automatically when `CRON_SECRET` is set in the project, which is what the route checks. An every-minute cron needs Vercel Pro; on Hobby, lower it to `*/5 * * * *` or rely on QStash alone.

## 4a. Owner Admin Panel

`/admin` is restricted to the emails in `ADMIN_EMAILS` (comma-separated). Signing in uses the normal Supabase account, and `/api/admin/session` then checks the email against the list on the server — the list is never sent to the browser. If `ADMIN_EMAILS` is empty, nobody can get in.

The panel's prices, landing copy and user counts are still mock data held in the page; saving does not write to `App_Settings` yet. That arrives with billing in milestone 5.

## 5. Tests

```sh
npm test           # everything
npm run test:db    # migrations + privacy rules, in PGlite (no Docker needed)
npm run test:unit  # safety engine, crypto, phone numbers
```

## Open items

- **SMS wording:** Stage 1 is the scope's exact text. Stage 2, the confirmation texts and the "Reply with your Safe Code" line are placeholders in `src/lib/server/messages.js`, waiting for client-approved wording (scope 9.5).
