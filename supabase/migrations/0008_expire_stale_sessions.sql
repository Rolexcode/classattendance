-- Sessions only changed status when something touched them, so an activated
-- session stayed "active" long after its time ran out. This lets the signed-in
-- lecturer's app close their own timed-out sessions: an active session whose
-- time is up becomes closed (at its scheduled end), and a session that was
-- never activated becomes expired.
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
     and exists (
       select 1 from public.courses c
        where c.id = s.course_id and c.lecturer_id = (select auth.uid())
     );
  get diagnostics closed_count = row_count;

  update public.attendance_sessions s
     set status = 'expired'
   where s.status = 'scheduled'
     and s.scheduled_end <= now()
     and exists (
       select 1 from public.courses c
        where c.id = s.course_id and c.lecturer_id = (select auth.uid())
     );
  get diagnostics expired_count = row_count;

  return closed_count + expired_count;
end;
$$;

revoke all on function public.expire_stale_sessions() from public, anon;
grant execute on function public.expire_stale_sessions() to authenticated;
