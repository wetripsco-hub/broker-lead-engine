-- Automatic daily emails to leads that have never been emailed.
-- One row per (broker-local date, local hour, timezone) so an hourly cron can
-- never send the same slot twice. Settings live in app_settings key 'auto_email'.

create table if not exists public.auto_email_runs (
  id          uuid primary key default gen_random_uuid(),
  run_date    date        not null,              -- date in the timezone below
  slot_hour   int         not null,              -- local hour (0-23) the slot fired for
  tz          text        not null,              -- IANA timezone, e.g. America/Chicago
  planned     int         not null default 0,
  sent        int         not null default 0,
  failed      int         not null default 0,
  note        text,
  created_at  timestamptz not null default now(),
  unique (run_date, slot_hour, tz)
);

alter table public.auto_email_runs enable row level security;

drop policy if exists auto_email_runs_admin_select on public.auto_email_runs;
create policy auto_email_runs_admin_select on public.auto_email_runs
  for select to authenticated using (public.is_admin());

-- Leads still waiting for their first email, in random order.
-- p_states are upper-case state/province codes; p_include_blank also takes
-- brokers with no state. Service role only (called from the cron route).
create or replace function public.auto_email_candidates(
  p_campaign uuid,
  p_states text[],
  p_include_blank boolean,
  p_limit int
)
returns table (
  lead_id uuid,
  assigned_agent_id uuid,
  company_name text,
  contact_name text,
  email text,
  mc_number text,
  state text,
  city text
)
language sql
stable
security definer
set search_path = public
as $$
  select l.id, l.assigned_agent_id, b.company_name, b.contact_name, b.email, b.mc_number, b.state, b.city
  from public.leads l
  join public.brokers b on b.id = l.broker_id
  where l.campaign_id = p_campaign
    and l.stage = 'new'
    and coalesce(l.do_not_call, false) = false
    and b.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    and (
      upper(trim(coalesce(b.state, ''))) = any(p_states)
      or (p_include_blank and trim(coalesce(b.state, '')) = '')
    )
    and not exists (
      select 1 from public.outreach_events e
      where e.lead_id = l.id and e.channel = 'email' and e.direction = 'outbound'
    )
  order by random()
  limit greatest(p_limit, 0);
$$;

-- How many first-email leads are waiting, per state (blank state = '').
create or replace function public.auto_email_pending_by_state(p_campaign uuid)
returns table (state text, n bigint)
language sql
stable
security definer
set search_path = public
as $$
  select upper(trim(coalesce(b.state, ''))) as state, count(*)::bigint
  from public.leads l
  join public.brokers b on b.id = l.broker_id
  where l.campaign_id = p_campaign
    and l.stage = 'new'
    and coalesce(l.do_not_call, false) = false
    and b.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    and not exists (
      select 1 from public.outreach_events e
      where e.lead_id = l.id and e.channel = 'email' and e.direction = 'outbound'
    )
  group by 1;
$$;

revoke all on function public.auto_email_candidates(uuid, text[], boolean, int) from public, anon, authenticated;
revoke all on function public.auto_email_pending_by_state(uuid) from public, anon, authenticated;
grant execute on function public.auto_email_candidates(uuid, text[], boolean, int) to service_role;
grant execute on function public.auto_email_pending_by_state(uuid) to service_role;
