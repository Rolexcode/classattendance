create table if not exists public.proximity_check_attempts (
 id bigint generated always as identity primary key,
 session_id uuid not null references public.attendance_sessions(id) on delete cascade,
 device_hash text not null,
 attempted_at timestamptz not null default now()
);
create index if not exists proximity_check_attempts_lookup on public.proximity_check_attempts(session_id,device_hash,attempted_at desc);
alter table public.proximity_check_attempts enable row level security;
revoke all on public.proximity_check_attempts from anon,authenticated;
grant all on public.proximity_check_attempts to service_role;
create or replace function public.consume_proximity_check(p_session_id uuid,p_device_hash text)
returns boolean language plpgsql security definer set search_path=public as $$
declare v_now timestamptz:=now(); v_count integer; v_last timestamptz;
begin
 perform pg_advisory_xact_lock(hashtextextended(p_session_id::text||':'||p_device_hash,0));
 select count(*),max(attempted_at) into v_count,v_last from public.proximity_check_attempts
 where session_id=p_session_id and device_hash=p_device_hash and attempted_at>v_now-interval '10 minutes';
 if v_count>=120 or (v_last is not null and v_last>v_now-interval '4 seconds') then return false; end if;
 insert into public.proximity_check_attempts(session_id,device_hash,attempted_at) values(p_session_id,p_device_hash,v_now);
 delete from public.proximity_check_attempts where attempted_at<v_now-interval '15 minutes';
 return true;
end; $$;
revoke all on function public.consume_proximity_check(uuid,text) from public,anon,authenticated;
grant execute on function public.consume_proximity_check(uuid,text) to service_role;
