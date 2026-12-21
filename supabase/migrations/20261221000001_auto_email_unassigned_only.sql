-- Auto email now only goes to leads nobody owns yet. After a successful send
-- the cron route assigns the lead to the default sender (see lib/auto-email).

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
    and l.assigned_agent_id is null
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
    and l.assigned_agent_id is null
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
