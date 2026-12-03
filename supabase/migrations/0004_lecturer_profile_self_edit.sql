-- Allow lecturers to edit only their own profile details.
-- Approval and review fields remain administrator-controlled.

grant update (full_name, academic_title, institution_name, faculty, department)
  on public.lecturer_profiles to authenticated;

drop policy if exists "lecturers_update_own_profile_details" on public.lecturer_profiles;
create policy "lecturers_update_own_profile_details"
  on public.lecturer_profiles
  for update
  to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));
