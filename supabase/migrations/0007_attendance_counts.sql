-- Check-ins per session, counted by the database so the dashboard never has to
-- download every attendance record. SECURITY INVOKER means Row Level Security
-- still applies: a lecturer only counts their own sessions' records.
create or replace function public.lecturer_attendance_counts()
returns table (session_id uuid, present_count bigint)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.session_id, count(*)::bigint
  from public.attendance_records r
  group by r.session_id
$$;

revoke all on function public.lecturer_attendance_counts() from public, anon;
grant execute on function public.lecturer_attendance_counts() to authenticated;
