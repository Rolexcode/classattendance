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
- Hosting: Cloudflare Pages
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
- The lecturer dashboard, courses, sessions, QR flow, check-in and attendance records still contain prototype behaviour and are being connected to the backend incrementally.
- Secure session lifecycle and student check-in must be implemented through trusted server-side functions before real attendance is accepted.
