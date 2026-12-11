-- Hardening and suspicious check-in flagging.
-- Every statement is idempotent so it applies cleanly to a fresh project and to
-- the live project, which still carries some hand-made legacy objects.

-- 1. A legacy policy let any signed-in account, approved or not, insert, update
--    and delete its own courses directly. Approval is enforced by the
--    approved_lecturers_* policies from migration 0002, so this one goes.
drop policy if exists "Lecturers manage their courses" on public.courses;

-- 2. Browser roles never need these table privileges. TRUNCATE in particular
--    is not covered by Row Level Security.
revoke truncate, references, trigger on public.courses from anon, authenticated;
revoke truncate, references, trigger on public.attendance_sessions from anon, authenticated;
revoke truncate, references, trigger on public.attendance_records from anon, authenticated;
revoke truncate, references, trigger on public.lecturer_profiles from anon, authenticated;
revoke all on function public.handle_new_lecturer() from public, anon, authenticated;

-- 3. Why a check-in was flagged. A flagged check-in is still recorded; the
--    lecturer decides what to do with it.
alter table public.attendance_records
  add column if not exists flag_reasons text[] not null default '{}';

-- 4. One rule for a session whose time runs out: an activated session becomes
--    closed at its scheduled end, a session that was never activated becomes
--    expired. Earlier code sometimes marked activated sessions as expired.
update public.attendance_sessions
   set status = 'closed',
       closed_at = coalesce(closed_at, scheduled_end)
 where status = 'expired'
   and activated_at is not null;

-- 5. Atomic check-in. Same signature as before, so the running Edge Function
--    keeps working while this is applied.
create or replace function public.record_student_check_in(
  p_session_id uuid,
  p_student_name text,
  p_matric_number text,
  p_device_hash text,
  p_latitude double precision,
  p_longitude double precision,
  p_accuracy_m double precision,
  p_distance_m double precision
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_session public.attendance_sessions%rowtype;
  v_record public.attendance_records%rowtype;
  v_constraint text;
  v_matric text;
  v_flags text[] := '{}';
begin
  if p_session_id is null
     or p_student_name is null
     or char_length(trim(p_student_name)) not between 2 and 120
     or p_matric_number is null
     or char_length(trim(p_matric_number)) not between 3 and 40
     or p_device_hash is null or length(p_device_hash) < 32
     or p_latitude is null or p_latitude not between -90 and 90
     or p_longitude is null or p_longitude not between -180 and 180
     or p_accuracy_m is null or p_accuracy_m <= 0 or p_accuracy_m > 100
     or p_distance_m is null or p_distance_m < 0 then
    return jsonb_build_object(
      'ok', false,
      'code', 'INVALID_ATTENDANCE_DATA',
      'error', 'The attendance details are invalid. Refresh and try again.'
    );
  end if;

  v_matric := upper(regexp_replace(trim(p_matric_number), '\s+', '', 'g'));

  select *
    into v_session
    from public.attendance_sessions
   where id = p_session_id
   for update;

  if not found then
    return jsonb_build_object(
      'ok', false,
      'code', 'SESSION_NOT_ACTIVE',
      'error', 'This attendance session is no longer available.'
    );
  end if;

  if v_session.status <> 'active' then
    return jsonb_build_object(
      'ok', false,
      'code', 'SESSION_NOT_ACTIVE',
      'error', 'This attendance session is not active or has already closed.'
    );
  end if;

  if v_session.scheduled_start is not null
     and now() < v_session.scheduled_start - interval '10 minutes' then
    return jsonb_build_object(
      'ok', false,
      'code', 'SESSION_NOT_OPEN',
      'error', 'Check-in is not open yet. Please wait for the scheduled lecture time.'
    );
  end if;

  if v_session.scheduled_end is not null and now() > v_session.scheduled_end then
    update public.attendance_sessions
       set status = 'closed', closed_at = coalesce(closed_at, scheduled_end)
     where id = p_session_id;

    return jsonb_build_object(
      'ok', false,
      'code', 'SESSION_EXPIRED',
      'error', 'The attendance window has ended.'
    );
  end if;

  -- The same device or matric re-sending (for example after a lost reply on a
  -- weak connection) is reported as the existing check-in.
  select *
    into v_record
    from public.attendance_records
   where session_id = p_session_id
     and device_key_hash = p_device_hash
     and normalized_matric_number = v_matric
   limit 1;

  if found then
    return jsonb_build_object(
      'ok', true,
      'duplicate', true,
      'attendance', jsonb_build_object(
        'id', v_record.id,
        'submitted_at', v_record.submitted_at,
        'verification_status', v_record.verification_status,
        'distance_from_lecturer_m', v_record.distance_from_lecturer_m
      )
    );
  end if;

  -- Real phones, even side by side, almost never report the exact same
  -- coordinates. An exact repeat usually means one phone submitting for several
  -- people from different browser tabs, or a fake-location app.
  if exists (
    select 1
      from public.attendance_records r
     where r.session_id = p_session_id
       and abs(r.student_latitude - p_latitude) < 0.000001
       and abs(r.student_longitude - p_longitude) < 0.000001
  ) then
    v_flags := array_append(v_flags, 'identical_location');
  end if;

  begin
    insert into public.attendance_records (
      session_id,
      student_name,
      matric_number,
      normalized_matric_number,
      device_key_hash,
      student_latitude,
      student_longitude,
      student_accuracy_m,
      distance_from_lecturer_m,
      verification_status,
      flag_reasons
    ) values (
      p_session_id,
      trim(p_student_name),
      v_matric,
      v_matric,
      p_device_hash,
      p_latitude,
      p_longitude,
      p_accuracy_m,
      p_distance_m,
      case when cardinality(v_flags) > 0 then 'flagged' else 'accepted' end,
      v_flags
    )
    returning * into v_record;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;

    if v_constraint like 'attendance_one_matric_per_session%'
       or v_constraint = 'unique_student_per_session' then
      return jsonb_build_object(
        'ok', false,
        'code', 'MATRIC_ALREADY_CHECKED_IN',
        'error', 'This matric number has already been used to check in for this session on another phone. If this was not you, tell your lecturer.'
      );
    elsif v_constraint like 'attendance_one_device_per_session%' then
      return jsonb_build_object(
        'ok', false,
        'code', 'DEVICE_ALREADY_CHECKED_IN',
        'error', 'This phone has already been used to check in another student for this session. Each student must check in on their own phone.'
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'code', 'DUPLICATE_CHECK_IN',
      'error', 'A duplicate attendance entry was detected for this session.'
    );
  end;

  if 'identical_location' = any(v_flags) then
    update public.attendance_records r
       set verification_status = 'flagged',
           flag_reasons = case
             when 'identical_location' = any(r.flag_reasons) then r.flag_reasons
             else array_append(r.flag_reasons, 'identical_location')
           end
     where r.session_id = p_session_id
       and r.id <> v_record.id
       and abs(r.student_latitude - p_latitude) < 0.000001
       and abs(r.student_longitude - p_longitude) < 0.000001;
  end if;

  return jsonb_build_object(
    'ok', true,
    'attendance', jsonb_build_object(
      'id', v_record.id,
      'submitted_at', v_record.submitted_at,
      'verification_status', v_record.verification_status,
      'distance_from_lecturer_m', v_record.distance_from_lecturer_m
    )
  );
end;
$function$;

revoke all on function public.record_student_check_in(
  uuid, text, text, text, double precision, double precision, double precision, double precision
) from public, anon, authenticated;
grant execute on function public.record_student_check_in(
  uuid, text, text, text, double precision, double precision, double precision, double precision
) to service_role;

-- 6. Check-in and flag counts per session for the dashboard.
drop function if exists public.lecturer_attendance_counts();
create function public.lecturer_attendance_counts()
returns table (session_id uuid, present_count bigint, flagged_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.session_id,
         count(*)::bigint,
         count(*) filter (where r.verification_status = 'flagged')::bigint
  from public.attendance_records r
  group by r.session_id
$$;

revoke all on function public.lecturer_attendance_counts() from public, anon;
grant execute on function public.lecturer_attendance_counts() to authenticated;

-- 7. Timed-out sessions are closed on a schedule, not only when a lecturer
--    happens to open the dashboard.
create or replace function public.expire_all_stale_sessions()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  closed_count integer;
  expired_count integer;
begin
  update public.attendance_sessions
     set status = 'closed',
         closed_at = coalesce(closed_at, scheduled_end)
   where status = 'active'
     and scheduled_end <= now();
  get diagnostics closed_count = row_count;

  update public.attendance_sessions
     set status = 'expired'
   where status = 'scheduled'
     and scheduled_end <= now();
  get diagnostics expired_count = row_count;

  return closed_count + expired_count;
end;
$$;

revoke all on function public.expire_all_stale_sessions() from public, anon, authenticated;
grant execute on function public.expire_all_stale_sessions() to service_role;

do $$
begin
  create extension if not exists pg_cron;
  perform cron.schedule(
    'classattendance-expire-stale-sessions',
    '*/5 * * * *',
    'select public.expire_all_stale_sessions();'
  );
  perform cron.schedule(
    'classattendance-checkin-attempt-cleanup',
    '17 3 * * *',
    'select public.cleanup_old_checkin_attempts();'
  );
exception when others then
  raise notice 'pg_cron is unavailable (%); timed-out sessions still close when a lecturer opens the dashboard.', sqlerrm;
end;
$$;
