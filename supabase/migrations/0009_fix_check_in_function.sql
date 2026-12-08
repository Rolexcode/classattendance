-- Three fixes to record_student_check_in:
-- 1. It looked for unique-index names without the "_uidx" suffix, so the friendly
--    "matric already used" / "device already used" messages never appeared and
--    every duplicate fell through to a generic one. It also knows the legacy
--    unique_student_per_session index.
-- 2. The whitespace pattern was written '\\s+' (a literal backslash), so spaces
--    inside a matric number were never removed.
-- 3. If the same device re-sends the same matric (for example the first reply was
--    lost on a weak connection), report the existing check-in as a success.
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
       set status = 'expired', closed_at = now()
     where id = p_session_id;

    return jsonb_build_object(
      'ok', false,
      'code', 'SESSION_EXPIRED',
      'error', 'The attendance window has ended.'
    );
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
      verification_status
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
      'accepted'
    )
    returning * into v_record;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;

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

    if v_constraint in ('attendance_one_matric_per_session_uidx', 'unique_student_per_session') then
      return jsonb_build_object(
        'ok', false,
        'code', 'MATRIC_ALREADY_CHECKED_IN',
        'error', 'This matric number has already been used to check in for this session.'
      );
    elsif v_constraint = 'attendance_one_device_per_session_uidx' then
      return jsonb_build_object(
        'ok', false,
        'code', 'DEVICE_ALREADY_CHECKED_IN',
        'error', 'This browser has already been used to check in for this session. Each student must use their own device and browser.'
      );
    end if;

    return jsonb_build_object(
      'ok', false,
      'code', 'DUPLICATE_CHECK_IN',
      'error', 'A duplicate attendance entry was detected for this session.'
    );
  end;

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
