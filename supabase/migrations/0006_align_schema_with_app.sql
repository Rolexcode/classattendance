-- Align the database with what the app and Edge Functions actually use.
-- Every statement is idempotent, so it is safe on a fresh project and on the
-- live project, where the same changes were already applied by hand.

-- 1. Session status. The live table predated this repo and only allowed
--    scheduled / open / closed, which made activation fail.
alter table public.attendance_sessions
  drop constraint if exists attendance_sessions_status_check;
alter table public.attendance_sessions
  add constraint attendance_sessions_status_check
  check (status in ('scheduled', 'active', 'closed', 'expired'));

-- 2. Lecturer read access. Legacy policies compared a lecturer_id column that
--    the app never fills in, so lecturers could not see their own sessions or
--    check-ins after a reload. Access is inherited from course ownership.
--    Browser writes stay revoked (migration 0003).
drop policy if exists "Lecturers manage their sessions" on public.attendance_sessions;
drop policy if exists "Lecturers view their attendance" on public.attendance_records;

drop policy if exists "lecturers_select_own_sessions" on public.attendance_sessions;
create policy "lecturers_select_own_sessions"
  on public.attendance_sessions for select to authenticated
  using (
    exists (
      select 1 from public.courses c
      where c.id = course_id and c.lecturer_id = (select auth.uid())
    )
  );

drop policy if exists "lecturers_read_own_attendance" on public.attendance_records;
create policy "lecturers_read_own_attendance"
  on public.attendance_records for select to authenticated
  using (
    exists (
      select 1
      from public.attendance_sessions s
      join public.courses c on c.id = s.course_id
      where s.id = session_id and c.lecturer_id = (select auth.uid())
    )
  );

-- 3. One lecturer cannot have two courses with the same code, ignoring case
--    and spaces ("IDD 101" and "idd101" are the same course).
create unique index if not exists courses_lecturer_code_uidx
  on public.courses (lecturer_id, lower(regexp_replace(course_code, '\s+', '', 'g')));

-- 4. Cascading foreign keys. The live tables only had composite
--    (id, lecturer_id) keys, which never fire because new sessions leave the
--    legacy lecturer_id null. Deleting a course left orphaned sessions behind.
alter table public.attendance_sessions
  drop constraint if exists attendance_sessions_course_id_fkey;
alter table public.attendance_sessions
  add constraint attendance_sessions_course_id_fkey
  foreign key (course_id) references public.courses(id) on delete cascade;

alter table public.attendance_records
  drop constraint if exists attendance_records_session_id_fkey;
alter table public.attendance_records
  add constraint attendance_records_session_id_fkey
  foreign key (session_id) references public.attendance_sessions(id) on delete cascade;
