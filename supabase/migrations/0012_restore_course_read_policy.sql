-- Restore a lecturer's read access to their own courses.
--
-- Migration 0010 dropped the legacy "Lecturers manage their courses" policy. On the
-- live project that policy was also the only thing letting a lecturer READ their own
-- courses, because the select policy from the original schema had never been created
-- there. Sessions, check-ins and the dashboard counts all check course ownership, so
-- after 0010 the whole lecturer dashboard came back empty.
--
-- Writes stay restricted to approved lecturers by the approved_lecturers_* policies.
-- Idempotent, so it is safe on a fresh project and on the live one (already applied).
drop policy if exists "lecturers_select_own_courses" on public.courses;
create policy "lecturers_select_own_courses"
  on public.courses for select to authenticated
  using (lecturer_id = (select auth.uid()));
