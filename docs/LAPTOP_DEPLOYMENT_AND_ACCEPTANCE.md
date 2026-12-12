# ClassAttendance — laptop deployment and verification

This runbook collects the remaining integration work after the code changes. Run it from the project root on the laptop. Never paste Supabase service-role keys, database passwords, or access tokens into chat or commit them to Git.

## 1. Pull and verify the latest code

```bash
git pull origin main
npm ci
npm run build
```

The GitHub Actions workflow also runs the production build on pushes to `main`. A green CI run confirms the frontend TypeScript/build step, not live Supabase behavior.

## 2. Link Supabase and apply every migration

```bash
supabase login
supabase link --project-ref rcaieafdftxpmpcafyax
supabase db push
```

Review the migration list in the Supabase dashboard after pushing. The migrations that must be present include:

- `0001_initial_schema.sql`
- `0002_lecturer_profiles_and_approval.sql`
- `0003_secure_attendance_lifecycle.sql`
- `0004_lecturer_profile_self_edit.sql`
- `0005_atomic_checkin_and_attempt_retention.sql`
- `0006_align_schema_with_app.sql`
- `0007_attendance_counts.sql`
- `0008_expire_stale_sessions.sql`
- `0009_fix_check_in_function.sql`
- `0010_harden_and_flag_checkins.sql` (also schedules session expiry and attempt cleanup with `pg_cron` when available)

Do not manually paste a migration into the SQL editor if the CLI has already applied it.

## 3. Confirm the admin identity before configuring access

The admin Edge Function compares `auth.users.id` with `CLASSATTENDANCE_ADMIN_IDS`. Do not assume a lecturer profile ID is the Auth UID without checking.

In Supabase SQL Editor, inspect the intended admin account's Auth UUID (or use the Auth Users dashboard). Then configure the Edge Function secret with that exact UUID:

```bash
supabase secrets set CLASSATTENDANCE_ADMIN_IDS=THE_CONFIRMED_AUTH_USER_UUID
```

For multiple admins, use comma-separated Auth UUIDs. Do not put email addresses or lecturer profile IDs in this setting.

## 4. Deploy the Edge Functions

```bash
supabase functions deploy create-session
supabase functions deploy activate-session
supabase functions deploy close-session
supabase functions deploy rotate-session-qr
supabase functions deploy student-check-in --no-verify-jwt
supabase functions deploy admin-review
```

The project config keeps JWT verification enabled for lecturer/admin functions and disabled only for the public student check-in endpoint. The function itself still validates the QR token and all attendance rules.

## 5. Configure the frontend environment in Vercel

Confirm the Production (and Preview, if used) environment variables:

- `VITE_SUPABASE_URL` = `https://rcaieafdftxpmpcafyax.supabase.co`
- `VITE_SUPABASE_PUBLISHABLE_KEY` = the project's publishable/anon client key

Only the publishable client key belongs in frontend environment variables. Never use the service-role key as a `VITE_*` variable.

Trigger a production deployment after confirming the variables and the GitHub main branch is current.

## 6. Configure rate-limit cleanup

Migration 0005 adds `public.cleanup_old_checkin_attempts()`, which deletes rate-limit attempt rows older than 30 days. This function is restricted to trusted server-side execution.

First check whether `pg_cron` is available:

```sql
select extname from pg_extension where extname = 'pg_cron';
```

If it is available and enabled for the project, schedule a daily cleanup from the SQL Editor:

```sql
select cron.schedule(
  'classattendance-checkin-attempt-cleanup',
  '17 2 * * *',
  $$select public.cleanup_old_checkin_attempts();$$
);
```

If `pg_cron` is unavailable, do not run the schedule statement. Use a trusted server-side scheduled job or run the cleanup function periodically through an authorized maintenance process. Do not expose this function to anon/authenticated clients.

## 7. Live acceptance tests

Use a real lecturer account and at least two separate student devices/browsers. Confirm:

1. Unapproved lecturer cannot create or activate sessions.
2. Approved lecturer can create a course and schedule a session.
3. Scheduled QR does not accept check-ins before activation.
4. Lecturer activation captures a location and activates the session.
5. Student with valid QR, accurate GPS and in-radius location checks in successfully.
6. Same matric number cannot check in twice in one session.
7. Same browser/device cannot check in as a second student in one session.
8. A different device can check in with a different matric number.
9. Student outside the allowed radius is rejected.
10. Poor GPS accuracy is rejected with a useful message.
11. Replaced/rotated QR token stops working.
12. Closing a session prevents any later check-in.
13. Race test: submit check-in while closing the session; the database row lock must ensure either the check-in commits before close or it is rejected after close—never a late insert after closure.
14. Lecturer can edit their own profile details but cannot edit approval status.
15. Non-admin signed-in user receives 403 from admin review; configured admin can list and review lecturers.
16. Attendance remains available after CSV export; export must not delete records.
17. Test on a low-end Android phone and a slower mobile connection; record first-load timing and check-in completion time.

Device binding is browser storage based, not hardware fingerprinting. Clearing browser storage or switching browsers can change the identifier. The policy remains one browser/device per student per session; there is no shared-device exception.

## 8. Performance measurement

Run Lighthouse against the deployed student check-in URL and lecturer workspace on mobile settings. Record LCP, INP, CLS, total transferred bytes and the first screen's network waterfall. Do not claim a sub-second first screen until measured on representative mobile hardware/network conditions.

## Completion rule

The product is ready for a controlled pilot only after migrations are applied, functions are deployed, admin authorization is configured, the live acceptance tests pass, and production performance has been measured. Keep the test results and any failures in the project notes.
