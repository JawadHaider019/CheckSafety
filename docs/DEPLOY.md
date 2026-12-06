# Deploy checklist — our own Vercel (preview)

Everything here goes on **our** Vercel account, never the client's (Developer Scope, working rules).
Sandbox/test keys only; live keys are switched on at handover.

Deploying is what unblocks the rest of weeks 1–3: QStash and Twilio both refuse `localhost`, so until
there is a public https URL no timer job is ever scheduled and no webhook can reach the app.

## 1. Create the project

From `frontend/`:

```sh
npx vercel link        # our account, new project, e.g. "checksafe-preview"
npx vercel --prod      # or push the branch and let Vercel build it
```

Root directory is `frontend/`. Framework preset: Next.js. No build-command override.

Note the URL it prints (`https://<project>.vercel.app`) — step 2 needs it.

## 2. Environment variables

Set these in **Project → Settings → Environment Variables**, for Production *and* Preview. Values come
from `.env.local`; `.env.example` lists every name.

| Variable | Value | Notes |
|---|---|---|
| `APP_BASE_URL` | the deployed https URL, no trailing slash | Must be the **exact** URL providers call: Twilio signature checks and QStash job URLs are built from it. |
| `NEXT_PUBLIC_SUPABASE_URL` | from `.env.local` | |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | from `.env.local` | Public by design; RLS is what protects the data. |
| `SUPABASE_SERVICE_ROLE_KEY` | from `.env.local` | Server only. Never prefix with `NEXT_PUBLIC_`. |
| `HMAC_SECRET_KEY` | from `.env.local` | Changing it orphans every stored client hash. |
| `VAULT_ENCRYPTION_KEY` | from `.env.local` | Changing it makes the encrypted phone vault unreadable. |
| `QSTASH_TOKEN` | from `.env.local` | |
| `QSTASH_CURRENT_SIGNING_KEY` | from `.env.local` | |
| `QSTASH_NEXT_SIGNING_KEY` | from `.env.local` | |
| `CRON_SECRET` | from `.env.local` | Vercel Cron sends it as a bearer token on `/api/jobs/tick`. |
| `ADMIN_EMAILS` | comma-separated owner emails | Empty means nobody can open `/admin`. |
| `QSTASH_URL` | only if overriding the default | Optional. |

Twilio, Veriff and Paddle keys stay unset for now. The app starts fine without them; Twilio webhooks
return 403 and alert SMS cannot send, which is expected until sandbox Twilio keys exist.

Redeploy after setting them — Vercel only picks up env vars on a new build.

## 3. Every-minute backup check

Two independent triggers, both pointing at `/api/jobs/tick`. Set up at least one.

**QStash** (preferred — it is the same scheduler the timers use):

```sh
npm run setup:qstash            # reads APP_BASE_URL and QSTASH_TOKEN
npm run setup:qstash -- --list  # confirm it exists
```

Run it with `APP_BASE_URL` already pointing at the deployed URL, not localhost.

**Vercel Cron** is already declared in `vercel.json` and needs no setup beyond `CRON_SECRET` being set.
An every-minute cron needs Vercel Pro; on Hobby, lower the schedule in `vercel.json` to `*/5 * * * *`
and rely on QStash for minute-level cover.

## 4. Smoke test on the deployment

- [ ] Sign up, confirm the email, sign in.
- [ ] `/dashboard` loads, counter and grace banner render, no horizontal scroll at 390px.
- [ ] Start a session. `Active_Session.Timer_Job_ID` is now **non-null** (it stays null on localhost) — this is the single clearest sign the deploy worked.
- [ ] Enter the Safe Code: status goes to `Closed Safely`, jobs cancelled, vault row deleted.
- [ ] `POST /api/jobs/tick` with the `CRON_SECRET` bearer token returns a JSON summary.
- [ ] Create the private SOS link, open it on a real iPhone and a real Android with no session signed in, add it to the home screen, confirm it opens full screen and shows the worker's own emergency number.
- [ ] `/admin` lets an `ADMIN_EMAILS` address in and refuses everyone else.

Alert SMS, masked calls and the SMS fallback stay untestable until Twilio sandbox keys are added; the
webhook URLs to register then are in `BACKEND_SETUP.md` step 3.

## 5. Weekly preview link

The scope asks for a live preview link at the end of every week. Once the project exists, the
production URL is stable and can be re-shared each week.
