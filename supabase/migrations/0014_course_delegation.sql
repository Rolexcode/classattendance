-- Course delegation: a lecturer can delegate ONE course to a head of class
-- (HOC) who can run attendance for that course only.
--
-- Security model:
--   * Privilege comes only from an active, unexpired public.course_delegates
--     row. The account_type a client puts in signup metadata only decides
--     which profile row is created; it grants nothing by itself.
--   * Delegates never enter the lecturer approval queue and never get a
--     lecturer_profiles row (unless they separately register as a lecturer).
--   * course_delegates is written only by the manage-delegation Edge Function
--     (service role). Browsers can read the rows that concern them, and the
--     invite token hash column is not readable from the browser at all.
--   * can_manage_course() is the single permission check shared by RLS
--     policies and Edge Functions: approved course owner, or active
--     unexpired delegate. Note the owner must be an APPROVED lecturer, so a
--     pending/suspended owner also loses session/record reads through RLS
--     (the frontend already blocks those accounts). A delegation is not
--     affected by the lecturer's later suspension; revoking stays an owner
--     action, so a suspended lecturer's delegations need an admin to clear.
-- Idempotent where practical, so it is safe on a fresh project and on the
-- live one. Apply this migration BEFORE deploying the updated Edge Functions
-- and frontend.

-- ---------------------------------------------------------------------------
-- 1. profiles: one row per account, lecturer or delegate.
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  full_name text not null check (char_length(trim(full_name)) between 2 and 120),
  account_type text not null default 'lecturer'
    check (account_type in ('lecturer', 'delegate')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Backfill every existing lecturer.
insert into public.profiles (id, full_name, account_type)
select id, full_name, 'lecturer'
from public.lecturer_profiles
on conflict (id) do nothing;

alter table public.profiles enable row level security;

revoke all on public.profiles from public, anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.profiles to service_role;

drop policy if exists "users_read_own_profile" on public.profiles;
create policy "users_read_own_profile"
  on public.profiles
  for select
  to authenticated
  using (id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- 2. course_delegates: one delegation of one course to one person.
-- ---------------------------------------------------------------------------
create table if not exists public.course_delegates (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  -- The inviting lecturer (the course owner at invite time).
  lecturer_id uuid not null references auth.users(id) on delete cascade,
  -- Set when the invite is accepted; null while merely invited.
  delegate_user_id uuid references auth.users(id) on delete set null,
  invited_email text not null
    check (
      invited_email = lower(trim(invited_email))
      and position('@' in invited_email) > 1
      and char_length(invited_email) <= 254
    ),
  invitee_name text check (
    invitee_name is null or char_length(trim(invitee_name)) between 2 and 120
  ),
  role text not null default 'hoc' check (role = 'hoc'),
  status text not null default 'invited'
    check (status in ('invited', 'active', 'revoked', 'expired')),
  -- Only a SHA-256 hash of the single-use invite token is stored. Cleared on
  -- accept/revoke/expiry so a used link can never be replayed.
  invite_token_hash text,
  invite_expires_at timestamptz,
  -- Delegation expiry; defaults to roughly one semester.
  expires_at timestamptz not null default (now() + interval '5 months'),
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- At most one live (invited or active) delegation per course + email.
create unique index if not exists course_delegates_one_live_per_email_uidx
  on public.course_delegates (course_id, invited_email)
  where status in ('invited', 'active');

create index if not exists course_delegates_course_idx
  on public.course_delegates (course_id, created_at desc);

create index if not exists course_delegates_delegate_user_idx
  on public.course_delegates (delegate_user_id, status)
  where delegate_user_id is not null;

create unique index if not exists course_delegates_invite_token_hash_uidx
  on public.course_delegates (invite_token_hash)
  where invite_token_hash is not null;

alter table public.course_delegates enable row level security;

-- Browsers may only read, and never the token hash column. All writes go
-- through the manage-delegation Edge Function with the service role.
revoke all on public.course_delegates from public, anon, authenticated;
grant select (
  id, course_id, lecturer_id, delegate_user_id, invited_email, invitee_name,
  role, status, invite_expires_at, expires_at, accepted_at, revoked_at,
  created_at, updated_at
) on public.course_delegates to authenticated;
grant select, insert, update, delete on public.course_delegates to service_role;

-- ---------------------------------------------------------------------------
-- 3. Session audit: who activated / closed, alongside existing created_by.
--    closed_by stays null when a session is auto-closed by expiry.
-- ---------------------------------------------------------------------------
alter table public.attendance_sessions
  add column if not exists activated_by uuid references auth.users(id) on delete set null;
alter table public.attendance_sessions
  add column if not exists closed_by uuid references auth.users(id) on delete set null;

-- ---------------------------------------------------------------------------
-- 4. Permission helpers.
-- ---------------------------------------------------------------------------
create or replace function public.is_approved_lecturer(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.lecturer_profiles
    where id = p_user_id
      and verification_status = 'approved'
  );
$$;

revoke all on function public.is_approved_lecturer(uuid) from public, anon;
grant execute on function public.is_approved_lecturer(uuid)
  to authenticated, service_role;

create or replace function public.is_course_owner(
  p_course_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.courses
    where id = p_course_id
      and lecturer_id = p_user_id
  );
$$;

revoke all on function public.is_course_owner(uuid, uuid) from public, anon;
grant execute on function public.is_course_owner(uuid, uuid)
  to authenticated, service_role;

create or replace function public.can_manage_course(
  p_course_id uuid,
  p_user_id uuid
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select
    -- Approved owner.
    exists (
      select 1
      from public.courses c
      where c.id = p_course_id
        and c.lecturer_id = p_user_id
        and public.is_approved_lecturer(p_user_id)
    )
    -- Or an active, unexpired delegate for exactly this course.
    or exists (
      select 1
      from public.course_delegates d
      where d.course_id = p_course_id
        and d.delegate_user_id = p_user_id
        and d.status = 'active'
        and d.expires_at > now()
    );
$$;

revoke all on function public.can_manage_course(uuid, uuid) from public, anon;
grant execute on function public.can_manage_course(uuid, uuid)
  to authenticated, service_role;

-- course_delegates read policies (defined after is_course_owner exists).
drop policy if exists "course_owners_read_delegates" on public.course_delegates;
create policy "course_owners_read_delegates"
  on public.course_delegates
  for select
  to authenticated
  using (public.is_course_owner(course_id, (select auth.uid())));

drop policy if exists "delegates_read_own_delegations" on public.course_delegates;
create policy "delegates_read_own_delegations"
  on public.course_delegates
  for select
  to authenticated
  using (delegate_user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- 5. RLS: course managers (owner or delegate) read courses/sessions/records.
--    Course writes stay owner-and-approved only (migration 0002 policies).
-- ---------------------------------------------------------------------------
drop policy if exists "lecturers_select_own_courses" on public.courses;
drop policy if exists "course_managers_select_courses" on public.courses;
create policy "course_managers_select_courses"
  on public.courses
  for select
  to authenticated
  using (
    -- Owners can always read their own courses (unchanged, even while their
    -- lecturer approval is pending); delegates read via can_manage_course.
    lecturer_id = (select auth.uid())
    or public.can_manage_course(id, (select auth.uid()))
  );

drop policy if exists "lecturers_select_own_sessions" on public.attendance_sessions;
drop policy if exists "course_managers_select_sessions" on public.attendance_sessions;
create policy "course_managers_select_sessions"
  on public.attendance_sessions
  for select
  to authenticated
  using (public.can_manage_course(course_id, (select auth.uid())));

drop policy if exists "lecturers_read_own_attendance" on public.attendance_records;
drop policy if exists "course_managers_read_attendance" on public.attendance_records;
create policy "course_managers_read_attendance"
  on public.attendance_records
  for select
  to authenticated
  using (
    exists (
      select 1
      from public.attendance_sessions s
      where s.id = session_id
        and public.can_manage_course(s.course_id, (select auth.uid()))
    )
  );

-- lecturer_attendance_counts() is SECURITY INVOKER, so the records policy
-- above already scopes counts to courses the caller manages. No change.

-- ---------------------------------------------------------------------------
-- 6. Signup trigger split. account_type metadata only picks the profile row;
--    it never grants course access (that is course_delegates' job).
-- ---------------------------------------------------------------------------
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_account_type text := coalesce(new.raw_user_meta_data ->> 'account_type', 'lecturer');
  v_full_name text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'full_name', '')), '');
  v_institution text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'institution_name', '')), '');
  v_faculty text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'faculty', '')), '');
  v_department text := nullif(trim(coalesce(new.raw_user_meta_data ->> 'department', '')), '');
begin
  if v_account_type = 'delegate' then
    -- Delegate (HOC) signup: name only, no lecturer profile, no approval
    -- queue. Course access arrives only when an invite is accepted.
    if v_full_name is null then
      raise exception 'Delegate registration requires a full name';
    end if;

    insert into public.profiles (id, full_name, account_type)
    values (new.id, v_full_name, 'delegate')
    on conflict (id) do nothing;

    return new;
  end if;

  -- Default lecturer path, unchanged from migration 0002.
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

  insert into public.profiles (id, full_name, account_type)
  values (new.id, v_full_name, 'lecturer')
  on conflict (id) do nothing;

  return new;
end;
$$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_lecturer on auth.users;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row
  execute function public.handle_new_user();

drop function if exists public.handle_new_lecturer();

-- ---------------------------------------------------------------------------
-- 7. updated_at maintenance for the new tables.
-- ---------------------------------------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

revoke all on function public.set_updated_at() from public, anon, authenticated;

drop trigger if exists profiles_set_updated_at on public.profiles;
create trigger profiles_set_updated_at
  before update on public.profiles
  for each row
  execute function public.set_updated_at();

drop trigger if exists course_delegates_set_updated_at on public.course_delegates;
create trigger course_delegates_set_updated_at
  before update on public.course_delegates
  for each row
  execute function public.set_updated_at();

-- ---------------------------------------------------------------------------
-- 8. Timed-out sessions: delegates opening the dashboard close their
--    delegated courses' stale sessions too. closed_by stays null because
--    the close is by expiry, not by a person.
-- ---------------------------------------------------------------------------
create or replace function public.expire_stale_sessions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  closed_count integer;
  expired_count integer;
begin
  update public.attendance_sessions s
     set status = 'closed',
         closed_at = coalesce(s.closed_at, s.scheduled_end)
   where s.status = 'active'
     and s.scheduled_end <= now()
     and public.can_manage_course(s.course_id, (select auth.uid()));
  get diagnostics closed_count = row_count;

  update public.attendance_sessions s
     set status = 'expired'
   where s.status = 'scheduled'
     and s.scheduled_end <= now()
     and public.can_manage_course(s.course_id, (select auth.uid()));
  get diagnostics expired_count = row_count;

  return closed_count + expired_count;
end;
$$;

revoke all on function public.expire_stale_sessions() from public, anon;
grant execute on function public.expire_stale_sessions() to authenticated;
