-- More location-based review flags.
-- typed_location: coordinates rounded to four decimal places, which real phone
--   GPS does not produce.
-- matric_contested: another phone tried to check in with a matric number that
--   already has a check-in in this session.
-- Same function signature as before, so the running Edge Function keeps working.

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

  -- Phone GPS reports coordinates to many decimal places. A reading rounded to
  -- four places (about 11 metres) was almost certainly typed in by hand, for
  -- example in a browser's location override or a direct request.
  if p_latitude::numeric = round(p_latitude::numeric, 4)
     or p_longitude::numeric = round(p_longitude::numeric, 4) then
    v_flags := array_append(v_flags, 'typed_location');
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
      -- Someone on another phone tried a matric number that is already checked
      -- in. Either check-in may be the false one, so the existing record is
      -- marked for the lecturer to look at.
      update public.attendance_records r
         set verification_status = 'flagged',
             flag_reasons = case
               when 'matric_contested' = any(r.flag_reasons) then r.flag_reasons
               else array_append(r.flag_reasons, 'matric_contested')
             end
       where r.session_id = p_session_id
         and r.normalized_matric_number = v_matric;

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
