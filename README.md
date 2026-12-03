# ClassAttendance

A mobile-first attendance platform designed for university classrooms.

ClassAttendance helps lecturers create attendance sessions, share or print session QR codes, verify student check-ins using session-specific location proximity, and export attendance records.

## Product principles

- A lecturer creates a course once and creates a new attendance session for each lecture.
- QR codes can be generated and printed before the lecturer reaches the venue.
- A session becomes eligible to accept check-ins only after the lecturer activates it at the actual venue.
- The lecturer's location is captured per session, not permanently attached to a course or classroom.
- Students should be able to check in without creating a mandatory account.
- Attendance records are persisted securely so lecturers can retrieve and export them later.
- Location checks reduce proxy attendance but are not represented as perfect proof of physical presence.

## Initial technology direction

- Frontend: React + TypeScript + Vite
- Hosting: Vercel
- Database: PostgreSQL through Supabase during prototyping
- Server-side validation: Supabase Edge Functions / PostgreSQL constraints
- Exports: CSV first, XLSX afterwards

See docs/architecture.md for the rationale and initial system design.

## Development

```bash
npm install
npm run dev
```

## Status

- React + TypeScript frontend and Supabase browser client are in place.
- Lecturer registration and sign-in UI are connected to Supabase Auth.
- Lecturer profile creation and approval rules are defined in the SQL migrations.
- Lecturer courses load from Supabase and course creation is persisted.
- Session creation, activation, closing and QR rotation are implemented as authenticated Supabase Edge Functions.
- Student check-in is implemented as a public Edge Function with server-side token, time-window, GPS-distance, accuracy, duplicate and rate-limit checks.
- The lecturer UI uses server-created sessions and one-time QR tokens; the student route submits real check-in requests.
- Apply all migrations and deploy the Edge Functions before testing the live attendance flow. The latest laptop setup, admin configuration, cleanup scheduling, and live acceptance checklist is in [docs/LAPTOP_DEPLOYMENT_AND_ACCEPTANCE.md](docs/LAPTOP_DEPLOYMENT_AND_ACCEPTANCE.md).
