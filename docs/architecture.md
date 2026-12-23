# Initial Architecture

## 1. Product flow

1. Lecturer creates a course.
2. Lecturer creates an attendance session before class.
3. The system creates a unique, unguessable session URL/QR payload.
4. Lecturer prints the QR code or shares the session link.
5. When the lecturer arrives, they activate that session.
6. Activation captures the lecturer's current location and records its accuracy and timestamp.
7. Students scan the pre-generated QR code and request check-in.
8. The server validates session state, time window, location evidence and uniqueness.
9. Accepted attendance is persisted and appears on the lecturer's dashboard.
10. Lecturer closes the session and exports the attendance records.

## 2. Prepare vs activate

QR generation must not require the lecturer to be in the classroom. A lecturer may prepare and print the QR code in their office.

A prepared session is not yet accepting attendance. The lecturer activates it at the venue. Activation captures the location for that particular session. The printed QR code remains the session entry point; it does not contain the lecturer's coordinates.

Suggested session states:

- draft: created but not yet ready to use.
- scheduled: QR generated; waiting for lecturer activation.
- active: lecturer has activated the session and check-in is open.
- closed: check-in is no longer accepted.
- expired: session passed its expiry without being completed.

The server, not the browser, enforces these states and time boundaries.

## 3. Data persistence

A database is required. Browser-only storage cannot provide durable lecturer records, server-enforced duplicate prevention, secure session state or access across devices.

Persist only necessary data:

- Lecturer account and course ownership.
- Course metadata.
- Attendance session configuration and lifecycle.
- Lecturer's session-specific location and accuracy.
- Student-submitted identity fields.
- Attendance submission timestamp and verification outcome.
- A pseudonymous device/session identifier for duplicate controls.

Do not store continuous location history. Capture location only at activation/check-in and retain only what is needed for verification and audit.

## 4. Initial technology direction

### Frontend and hosting
React + TypeScript + Vite, deployed to Vercel.

Why: fast static delivery, straightforward Git-based deployment, and a free tier suitable for development and early pilots. The frontend should remain portable and not depend on Cloudflare-specific browser APIs.

### Database
PostgreSQL via Supabase for the first prototype.

Why: relational data, unique constraints, transactions, mature SQL, and a straightforward path to a conventional PostgreSQL host later. Use SQL migrations so the schema is not trapped in a dashboard.

### Server-side operations
Use trusted server-side functions for activation, check-in, session closing and exports. Never allow a browser to write an accepted attendance record directly without server validation.

Supabase Edge Functions are the initial candidate. Keep the domain logic separated from Supabase-specific request handling so the backend can be moved if needed.

## 5. Free-tier caveats

Free tiers are for development and controlled pilots, not a production uptime guarantee.

- Supabase Free currently includes a 500 MB database and 5 GB egress, but free projects may pause after one week of inactivity and do not include automatic backups.
- Vercel's Hobby plan is described as personal and non-commercial; check the plan before a university rollout.
- Re-check provider limits and terms before a public university-wide launch.
- Keep regular database exports/backups. Do not treat a free-tier database as the only copy of important institutional attendance records.

## 6. Location verification limits

Browser geolocation is a reported device location, not cryptographic proof of physical presence. GPS can be inaccurate indoors and can be spoofed.

The system should:

- Capture the lecturer's location when activating each session.
- Capture student location only during check-in.
- Store accuracy and capture timestamps.
- Calculate distance server-side.
- Use lecturer-selected radius with a sensible minimum/maximum policy.
- Return clear outcomes: accepted, outside radius, or insufficient accuracy.
- Never claim that geolocation alone eliminates proxy attendance.

## 7. Concurrency

The initial target is a 300-student class checking in within a short period, with multiple sessions across institutions.

Design for:

- One indexed attendance lookup per session/student.
- Database unique constraints for session + matric number and session + device key.
- Atomic check-in transactions.
- Short-lived server-side session validation.
- Connection pooling and bounded retries.
- Load tests at 300, 600 and 1,000 simultaneous check-in attempts.

Do not add queues to the critical check-in path unless load testing demonstrates a need. A student must receive a truthful success/failure response only after the database transaction commits.

## 8. Initial data model

- lecturers
- courses
- attendance_sessions
- attendance_records

A separate student account table is not mandatory for the first release. Student identity can be captured at check-in and optionally remembered on the device. The matric number is self-declared unless a later verification mechanism is enabled.

## 9. Security invariants

- QR tokens are cryptographically random and unguessable.
- QR tokens identify a session; they do not authorize attendance by themselves.
- Only an authenticated course owner — or an active, unexpired delegate for that exact course — can create, activate or close that course's sessions.
- Only active, unexpired sessions accept check-ins.
- The server calculates distance; clients never decide whether a location check passes.
- Duplicate constraints are enforced by PostgreSQL, not only by frontend logic.
- Lecturer exports are scoped to sessions belonging to that lecturer.
- Secrets are never committed to the repository or exposed in frontend bundles.


## 10. Implemented Edge Function contract

- `create-session` (authenticated): verifies lecturer approval and course ownership, creates a scheduled session, and returns a 256-bit random QR token once. Only the SHA-256 token hash is persisted.
- `activate-session` (authenticated): verifies lecturer approval and course ownership, validates reported GPS coordinates/accuracy, and transitions a scheduled session to active while recording that session's activation location.
- `close-session` (authenticated): closes a scheduled or active session for its owning lecturer.
- `rotate-session-qr` (authenticated): creates a replacement token and invalidates the previous QR.
- `student-check-in` (public): resolves the token hash, checks active state and schedule window, validates student GPS accuracy, calculates Haversine distance server-side, applies database-backed rate limits, and inserts attendance. Database unique constraints reject duplicate matric numbers and device keys. A repeat from the same device and matric is reported as the existing check-in. A check-in with exactly the same coordinates as another in the session is recorded but flagged, together with the earlier one, for the lecturer to review. The verification outcome is not returned to the student.
- `proximity-check` (public): returns a coarse signal level (0–4 bars) for a location reading against an active session, plus the course code and title. It never returns the exact distance or the lecturer's position and saves nothing.
- Client IPs for rate limiting are read from `cf-connecting-ip` / `x-real-ip`, which Cloudflare sets in front of Supabase; the first `x-forwarded-for` entry is client-controlled.

The raw QR token is intentionally not stored in the database. The lecturer browser keeps it in local storage until the session ends. If unavailable, rotating the QR invalidates previously printed/shared copies.

## 11. Operational deployment

1. Apply every migration in `supabase/migrations` in order (`supabase db push`).
2. Deploy all Edge Functions in `supabase/functions` with the Supabase CLI.
3. Keep `SUPABASE_SERVICE_ROLE_KEY` exclusively in the Edge Function environment; never put it in a `VITE_*` variable.
4. Test on HTTPS. Browser geolocation is generally unavailable on insecure origins other than localhost.

GPS and a self-declared matric number are deterrents, not proof of identity or physical presence. Device identifiers are random browser-generated pseudonyms and can be reset by clearing browser storage.

## 12. Course delegation (head of class)

A lecturer can delegate ONE course to its head of class (HOC). The HOC can
create/activate/close sessions, rotate the QR, and view/export that course's
attendance. They cannot edit or delete the course, manage delegates, or see
any other course. The lecturer keeps full oversight and can revoke instantly.

How it works:

- Migration `0014_course_delegation.sql` adds `profiles` (lecturer/delegate
  account type, backfilled for existing lecturers), `course_delegates`, and
  `attendance_sessions.activated_by` / `closed_by` audit columns (alongside
  `created_by`; `closed_by` stays null for auto-closed expired sessions, and
  a location recapture overwrites `activated_by` — it records whose position
  students are measured from).
- Signup trigger split: `account_type='delegate'` metadata creates only a
  delegate profile (name only, no institution/faculty/department, no lecturer
  approval queue). The default path is the unchanged lecturer registration.
  Metadata never grants access; privilege comes only from an active,
  unexpired `course_delegates` row.
- `can_manage_course(course_id, user_id)` is the single permission check,
  used by RLS select policies (courses/sessions/records) and by the session
  Edge Functions: approved course owner, or active unexpired delegate. A
  pending/suspended owner therefore also loses session/record reads through
  RLS (the frontend already blocks those accounts); a delegation is not
  affected by the lecturer's later suspension.
- `manage-delegation` Edge Function (service role; browsers never write
  `course_delegates`, and cannot read the invite token hash column):
  `invite` / `revoke` / `renew` are approved-owner-only; `accept` requires
  the signed-in email to match the invited email. Invite tokens are
  single-use, stored hashed, and expire after 7 days; delegations default to
  about one semester (+5 months) and can be renewed (including reactivating
  an expired/revoked delegation that was accepted before).
- Invites try Supabase Auth `inviteUserByEmail` (redirect to
  `/accept-delegation?token=…`) and always return a shareable accept link,
  so the lecturer can send it manually when email fails or the HOC already
  has an account. Set the optional `CLASSATTENDANCE_SITE_URL` Edge Function
  secret to pin the link origin; otherwise the calling browser's origin is
  used. Note Supabase free-tier email rate limits.
- Frontend: delegate-only accounts bypass the approval gate and see only
  delegated courses with an HOC badge; course creation and the Delegates
  panel are lecturer-only. Sessions show "Created/Activated/Closed by
  You/Lecturer/HOC". A user who is both lecturer and delegate gets both.

Deploy order for delegation: `supabase db push` (0014), then
`supabase functions deploy`, then the frontend. The frontend tolerates
shipping before the migration (missing tables/columns read as a plain
lecturer account), but invites only work once all three are live. Also add
`/accept-delegation` to the Supabase Auth redirect URL allow-list so invite
emails land on the accept page.

## 13. Optional class roster

A lecturer may upload a class list (CSV) for a course. It is optional,
per-course, and read-time only: the student check-in path is untouched, a
matric that is not on the list is flagged "Not on class list" in the
lecturer/HOC view and never blocked, and a course with no roster behaves
exactly as before. Deleting the roster never touches attendance records.

How it works:

- Migration `0015_course_roster.sql` adds `course_rosters` (one per course:
  source filename, uploaded by/at, student count) and `roster_students`
  (matric as written, `normalized_matric_number`, full name; unique per
  course + normalized matric). Browsers get SELECT only, scoped by RLS to
  the course owner or an active delegate (`can_manage_course()`); there are
  no browser insert/update/delete grants or policies, and no anon access.
- Matric matching uses the exact normalization check-in already stores:
  `upper(regexp_replace(trim(matric), '\s+', '', 'g'))` (trim, strip all
  whitespace, uppercase; slashes/hyphens kept). `src/lib/matric.ts` mirrors
  it for the browser and the Edge Function, pinned by tests.
- `manage-roster` Edge Function (service role) is the only writer:
  `replace` / `merge` / `delete`, approved-lecturer + course-owner only, so
  a delegate can view the roster but can never change it. Rows are
  re-validated server-side (cap 2,000 students, matric 3-40 chars, name
  2-120, de-duplicated by normalized matric; a merge that would pass the
  cap is rejected). Replace upserts the new students before deleting stale
  ones, so a mid-write failure leaves a superset of the new list and a
  retry converges; `student_count` is recounted after every write.
- CSV parsing is pure and preview-first (`src/lib/rosterCsv.ts`): header
  synonyms (matric/reg no/registration number; name/full name/student
  name), quoted fields, CRLF, Excel BOM, semicolon/tab delimiters, extra
  columns, and a no-header fallback (matric, name) that refuses files it
  cannot confidently read. The preview shows valid rows, duplicates
  (first kept, name conflicts called out), invalid rows with line numbers,
  and the diff against the current list (added/removed/renamed/unchanged)
  before the lecturer confirms replace or merge.
- Matching is pure and read-time (`src/lib/rosterMatch.ts`): a session
  splits into Present / Absent / Unknown tabs with counts; a present
  student whose typed name does not plausibly match the roster name
  (tolerant of order, dropped middle names, initials, hyphens, accents)
  gets a warning badge, never a block. Course attendance % per student is
  present sessions over held sessions, where held = active or closed
  (scheduled and expired sessions count against nobody); the owner can
  export it as CSV. The HOC sees the roster and tabs read-only, with no
  upload, delete, or full-roster export.

Deploy order for the roster: `supabase db push` (0015), then
`supabase functions deploy manage-roster` (or deploy all functions), then
the frontend. XLSX upload is a later addition; CSV is the supported
format.
