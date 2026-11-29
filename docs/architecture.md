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
React + TypeScript + Vite, deployed to Cloudflare Pages.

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
- Cloudflare Pages has a free plan, but its functions inherit Workers usage limits.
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
- Only an authenticated course owner can create, activate or close that course's sessions.
- Only active, unexpired sessions accept check-ins.
- The server calculates distance; clients never decide whether a location check passes.
- Duplicate constraints are enforced by PostgreSQL, not only by frontend logic.
- Lecturer exports are scoped to sessions belonging to that lecturer.
- Secrets are never committed to the repository or exposed in frontend bundles.
