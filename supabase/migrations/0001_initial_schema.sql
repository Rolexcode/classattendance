-- Initial relational schema for ClassAttendance.
-- Attendance writes must go through trusted server-side validation (Edge Function).
-- Never expose the Supabase service-role key to the browser.

create extension if not exists pgcrypto;

create table if not exists public.courses (
  id uuid primary key default gen_random_uuid(),
  lecturer_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (char_length(trim(title)) between 2 and 120),
  course_code text not null check (char_length(trim(course_code)) between 2 and 32),
  level text,
  institution_label text,
  expected_students integer check (expected_students is null or expected_students > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists courses_lecturer_created_idx
  on public.courses (lecturer_id, created_at desc);

create table if not exists public.attendance_sessions (
  id uuid primary key default gen_random_uuid(),
  course_id uuid not null references public.courses(id) on delete cascade,
  created_by uuid not null references auth.users(id) on delete cascade,
  status text not null default 'scheduled'
    check (status in ('scheduled', 'active', 'closed', 'expired')),
  -- Store only a hash of the random QR token, never the raw token.
  qr_token_hash text not null unique,
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  activated_at timestamptz,
  closed_at timestamptz,
  lecturer_latitude double precision,
  lecturer_longitude double precision,
  lecturer_accuracy_m double precision,
  location_captured_at timestamptz,
  allowed_radius_m integer not null check (allowed_radius_m between 1 and 5000),
  created_at timestamptz not null default now(),
  check (
    (lecturer_latitude is null and lecturer_longitude is null)
    or
    (lecturer_latitude between -90 and 90 and lecturer_longitude between -180 and 180)
  ),
  check (scheduled_end is null or scheduled_start is null or scheduled_end > scheduled_start)
);

create index if not exists attendance_sessions_course_created_idx
  on public.attendance_sessions (course_id, created_at desc);

create index if not exists attendance_sessions_status_window_idx
  on public.attendance_sessions (status, scheduled_start, scheduled_end);

create table if not exists public.attendance_records (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references public.attendance_sessions(id) on delete cascade,
  student_name text not null check (char_length(trim(student_name)) between 2 and 120),
  matric_number text not null check (char_length(trim(matric_number)) between 3 and 40),
  normalized_matric_number text not null,
  -- A pseudonymous browser-generated key hash; not a hardware identifier.
  device_key_hash text not null,
  student_latitude double precision not null check (student_latitude between -90 and 90),
  student_longitude double precision not null check (student_longitude between -180 and 180),
  student_accuracy_m double precision,
  distance_from_lecturer_m double precision not null check (distance_from_lecturer_m >= 0),
  verification_status text not null default 'accepted'
    check (verification_status in ('accepted', 'flagged')),
  submitted_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint attendance_one_matric_per_session
    unique (session_id, normalized_matric_number),
  constraint attendance_one_device_per_session
    unique (session_id, device_key_hash)
);

create index if not exists attendance_records_session_submitted_idx
  on public.attendance_records (session_id, submitted_at asc);

alter table public.courses enable row level security;
alter table public.attendance_sessions enable row level security;
alter table public.attendance_records enable row level security;

-- Lecturers can manage only courses they own.
create policy "lecturers_select_own_courses"
  on public.courses for select to authenticated
  using (lecturer_id = auth.uid());

create policy "lecturers_insert_own_courses"
  on public.courses for insert to authenticated
  with check (lecturer_id = auth.uid());

create policy "lecturers_update_own_courses"
  on public.courses for update to authenticated
  using (lecturer_id = auth.uid())
  with check (lecturer_id = auth.uid());

create policy "lecturers_delete_own_courses"
  on public.courses for delete to authenticated
  using (lecturer_id = auth.uid());

-- Session access is inherited from ownership of the parent course.
create policy "lecturers_select_own_sessions"
  on public.attendance_sessions for select to authenticated
  using (
    exists (
      select 1 from public.courses c
      where c.id = course_id and c.lecturer_id = auth.uid()
    )
  );

create policy "lecturers_insert_own_sessions"
  on public.attendance_sessions for insert to authenticated
  with check (
    created_by = auth.uid()
    and exists (
      select 1 from public.courses c
      where c.id = course_id and c.lecturer_id = auth.uid()
    )
  );

create policy "lecturers_update_own_sessions"
  on public.attendance_sessions for update to authenticated
  using (
    exists (
      select 1 from public.courses c
      where c.id = course_id and c.lecturer_id = auth.uid()
    )
  )
  with check (
    exists (
      select 1 from public.courses c
      where c.id = course_id and c.lecturer_id = auth.uid()
    )
  );

create policy "lecturers_delete_own_sessions"
  on public.attendance_sessions for delete to authenticated
  using (
    exists (
      select 1 from public.courses c
      where c.id = course_id and c.lecturer_id = auth.uid()
    )
  );

-- Lecturers may read records for their own sessions.
-- There is intentionally no browser insert/update/delete policy for attendance_records.
create policy "lecturers_read_own_attendance"
  on public.attendance_records for select to authenticated
  using (
    exists (
      select 1
      from public.attendance_sessions s
      join public.courses c on c.id = s.course_id
      where s.id = session_id and c.lecturer_id = auth.uid()
    )
  );
