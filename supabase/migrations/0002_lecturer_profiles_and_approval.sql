-- Lecturer identity and manual approval workflow.
-- Safe to re-run against a project where this setup was previously applied manually.

create table if not exists public.lecturer_profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null,
  academic_title text,
  institution_name text not null,
  faculty text not null,
  department text not null,
  verification_status text not null default 'pending'
    check (verification_status in ('pending', 'approved', 'rejected', 'suspended')),
  verification_document_path text,
  reviewed_at timestamptz,
  reviewed_by uuid references auth.users(id),
  review_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists lecturer_profiles_status_created_idx
  on public.lecturer_profiles (verification_status, created_at desc);

alter table public.lecturer_profiles enable row level security;

revoke all on public.lecturer_profiles from anon, authenticated;
grant select on public.lecturer_profiles to authenticated;

drop policy if exists "lecturers_read_own_profile" on public.lecturer_profiles;
create policy "lecturers_read_own_profile"
  on public.lecturer_profiles
  for select
  to authenticated
  using (id = (select auth.uid()));

create or replace function public.handle_new_lecturer()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_full_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '');
  v_institution text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'institution_name', '')), '');
  v_faculty text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'faculty', '')), '');
  v_department text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'department', '')), '');
begin
  if v_full_name is null or v_institution is null
     or v_faculty is null or v_department is null then
    raise exception 'Lecturer registration requires full name, institution, faculty and department';
  end if;

  insert into public.lecturer_profiles (
    id,
    full_name,
    academic_title,
    institution_name,
    faculty,
    department
  )
  values (
    new.id,
    v_full_name,
    nullif(trim(coalesce(new.raw_user_meta_data ->> 'academic_title', '')), ''),
    v_institution,
    v_faculty,
    v_department
  );

  return new;
end;
$$;

drop trigger if exists on_auth_user_created_lecturer on auth.users;
create trigger on_auth_user_created_lecturer
  after insert on auth.users
  for each row
  execute function public.handle_new_lecturer();

create or replace function public.is_approved_lecturer()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.lecturer_profiles
    where id = (select auth.uid())
      and verification_status = 'approved'
  );
$$;

revoke all on function public.is_approved_lecturer() from public, anon;
grant execute on function public.is_approved_lecturer() to authenticated;

-- Keep course reads scoped to the owner, but require approval for mutations.
drop policy if exists "lecturers_insert_own_courses" on public.courses;
drop policy if exists "lecturers_update_own_courses" on public.courses;
drop policy if exists "lecturers_delete_own_courses" on public.courses;

drop policy if exists "approved_lecturers_insert_courses" on public.courses;
create policy "approved_lecturers_insert_courses"
  on public.courses
  for insert
  to authenticated
  with check (
    lecturer_id = (select auth.uid())
    and (select public.is_approved_lecturer())
  );

drop policy if exists "approved_lecturers_update_courses" on public.courses;
create policy "approved_lecturers_update_courses"
  on public.courses
  for update
  to authenticated
  using (
    lecturer_id = (select auth.uid())
    and (select public.is_approved_lecturer())
  )
  with check (
    lecturer_id = (select auth.uid())
    and (select public.is_approved_lecturer())
  );

drop policy if exists "approved_lecturers_delete_courses" on public.courses;
create policy "approved_lecturers_delete_courses"
  on public.courses
  for delete
  to authenticated
  using (
    lecturer_id = (select auth.uid())
    and (select public.is_approved_lecturer())
  );
