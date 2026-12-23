-- Optional class roster: a lecturer may upload a CSV class list for a
-- course so attendance can be read against it (present / absent / unknown
-- matric, per-student attendance percentage).
--
-- Security model:
--   * The roster is optional and read-time only. The student check-in path
--     is untouched: a matric that is not on the class list is flagged in
--     the lecturer/HOC view, never blocked.
--   * Browsers can only READ the roster, and only for a course they own or
--     are an active delegate (HOC) for. There are deliberately no browser
--     insert/update/delete grants or policies.
--   * All writes go through the manage-roster Edge Function (service
--     role), which requires an approved lecturer who owns the course.
--     Delegates can view the match tabs but can never upload, replace,
--     merge or delete the roster.
--   * Students/public functions get nothing: no anon grant, no policy.
-- Idempotent where practical. Apply this migration BEFORE deploying the
-- manage-roster Edge Function and the updated frontend (the frontend
-- tolerates shipping first: a missing roster reads as "no class list").

-- ---------------------------------------------------------------------------
-- 1. course_rosters: one roster per course, with upload provenance.
-- ---------------------------------------------------------------------------
create table if not exists public.course_rosters (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null unique
    references public.courses(id) on delete cascade,
  source_filename text check (
    source_filename is null
    or char_length(trim(source_filename)) between 1 and 255
  ),
  uploaded_by uuid references auth.users(id) on delete set null,
  uploaded_at timestamptz not null default now(),
  -- Denormalised count, maintained by manage-roster after every write.
  -- Capped to match the upload limit in the parser and Edge Function.
  student_count integer not null default 0
    check (student_count between 0 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 2. roster_students: the class list itself.
--    normalized_matric_number is the matching key and must be produced the
--    same way check-in produces it (migration 0011):
--      upper(regexp_replace(trim(matric), '\s+', '', 'g'))
--    The checks below pin the stored value to that shape (uppercase, no
--    whitespace) without re-deriving it, so a value the Edge Function
--    normalized in JavaScript can never be rejected over a whitespace
--    character the two engines classify differently.
-- ---------------------------------------------------------------------------
create table if not exists public.roster_students (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null
    references public.courses(id) on delete cascade,
  matric_number text not null
    check (char_length(trim(matric_number)) between 3 and 40),
  normalized_matric_number text not null check (
    char_length(normalized_matric_number) between 1 and 40
    and normalized_matric_number = upper(normalized_matric_number)
    and normalized_matric_number !~ '\s'
  ),
  full_name text not null
    check (char_length(trim(full_name)) between 2 and 120),
  created_at timestamptz not null default now(),
  unique (course_id, normalized_matric_number)
);

create index if not exists roster_students_course_name_idx
  on public.roster_students (course_id, full_name);

-- ---------------------------------------------------------------------------
-- 3. RLS: course managers read; nobody writes from the browser.
--    The owner reads their own roster even while lecturer approval is
--    pending (mirroring the courses policy in migration 0014); a delegate
--    reads only while their delegation is active and unexpired, via
--    can_manage_course().
-- ---------------------------------------------------------------------------
alter table public.course_rosters enable row level security;
alter table public.roster_students enable row level security;

revoke all on public.course_rosters from public, anon, authenticated;
grant select on public.course_rosters to authenticated;
grant select, insert, update, delete on public.course_rosters to service_role;

revoke all on public.roster_students from public, anon, authenticated;
grant select on public.roster_students to authenticated;
grant select, insert, update, delete on public.roster_students to service_role;

drop policy if exists "course_managers_read_roster" on public.course_rosters;
create policy "course_managers_read_roster"
  on public.course_rosters
  for select
  to authenticated
  using (
    public.is_course_owner(course_id, (select auth.uid()))
    or public.can_manage_course(course_id, (select auth.uid()))
  );

drop policy if exists "course_managers_read_roster_students" on public.roster_students;
create policy "course_managers_read_roster_students"
  on public.roster_students
  for select
  to authenticated
  using (
    public.is_course_owner(course_id, (select auth.uid()))
    or public.can_manage_course(course_id, (select auth.uid()))
  );

-- No insert/update/delete policies for authenticated on either table, and
-- no grants to match: roster writes are manage-roster's job alone.

-- ---------------------------------------------------------------------------
-- 4. updated_at maintenance (set_updated_at() from migration 0014).
-- ---------------------------------------------------------------------------
drop trigger if exists course_rosters_set_updated_at on public.course_rosters;
create trigger course_rosters_set_updated_at
  before update on public.course_rosters
  for each row
  execute function public.set_updated_at();
