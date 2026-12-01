-- Secure session lifecycle and public student check-in rate limiting.
-- Session mutations and attendance inserts are performed only by Edge Functions
-- using the server-side service-role key. Never expose that key to the browser.

create table if not exists public.checkin_attempts (
  id bigint generated always as identity primary key,
  session_id uuid not null references public.attendance_sessions(id) on delete cascade,
  ip_hash text not null,
  device_hash text not null,
  attempted_at timestamptz not null default now()
);

create index if not exists checkin_attempts_ip_window_idx
  on public.checkin_attempts (session_id, ip_hash, attempted_at desc);

create index if not exists checkin_attempts_device_window_idx
  on public.checkin_attempts (session_id, device_hash, attempted_at desc);

alter table public.checkin_attempts enable row level security;
revoke all on public.checkin_attempts from public, anon, authenticated;

-- Browser clients must never be able to mutate sessions or insert attendance.
revoke insert, update, delete on public.attendance_sessions from anon, authenticated;
revoke insert, update, delete on public.attendance_records from anon, authenticated;

-- Called only by the Edge Function's service-role client. A university Wi-Fi
-- network may share one public IP, so the IP ceiling intentionally supports a
-- large lecture burst; the per-device ceiling is much lower.
create or replace function public.consume_checkin_attempt(
  p_session_id uuid,
  p_ip_hash text,
  p_device_hash text
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_ip_count bigint;
  v_device_count bigint;
begin
  if p_session_id is null
     or p_ip_hash is null or length(p_ip_hash) < 32
     or p_device_hash is null or length(p_device_hash) < 32 then
    raise exception 'Invalid rate-limit arguments';
  end if;

  perform pg_advisory_xact_lock(
    hashtextextended(p_session_id::text || ':ip:' || p_ip_hash, 0)
  );
  perform pg_advisory_xact_lock(
    hashtextextended(p_session_id::text || ':device:' || p_device_hash, 0)
  );

  insert into public.checkin_attempts (session_id, ip_hash, device_hash)
  values (p_session_id, p_ip_hash, p_device_hash);

  select count(*)
    into v_ip_count
    from public.checkin_attempts
   where session_id = p_session_id
     and ip_hash = p_ip_hash
     and attempted_at > now() - interval '10 minutes';

  select count(*)
    into v_device_count
    from public.checkin_attempts
   where session_id = p_session_id
     and device_hash = p_device_hash
     and attempted_at > now() - interval '10 minutes';

  return v_ip_count <= 600 and v_device_count <= 10;
end;
$$;

revoke all on function public.consume_checkin_attempt(uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.consume_checkin_attempt(uuid, text, text)
  to service_role;
