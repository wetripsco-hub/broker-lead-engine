-- Automatic follow-up emails, and AI answers to brokers who write back.
-- Both work only on leads that belong to the auto email's sender, so agents' leads are never touched.
-- Nothing is sent until it is switched on in Settings > Auto email (app_settings key 'auto_email').

-- Addresses that asked for no more email. Checked before every automatic email.
create table if not exists public.email_opt_outs (
  email      text primary key check (email = lower(trim(email))),
  lead_id    uuid references public.leads(id) on delete set null,
  reason     text,
  created_at timestamptz not null default now()
);

-- One row per email the AI has dealt with: a broker's reply, or our own email that got no answer.
create table if not exists public.email_ai_replies (
  id              uuid primary key default gen_random_uuid(),
  -- The email this is about. Unique, so the same email is never answered twice.
  source_event_id uuid not null unique references public.outreach_events(id) on delete cascade,
  lead_id         uuid not null references public.leads(id) on delete cascade,
  kind            text not null check (kind in ('reply', 'nudge')),
  status          text not null default 'working' check (status in ('working', 'draft', 'sent', 'skipped', 'failed')),
  -- What the broker wants: interested, question, not_now, stop, auto_reply, person.
  label           text,
  summary         text,
  draft           text,
  -- Why it waits for the admin, or why it failed.
  note            text,
  -- They asked us to come back later: leave them alone for this many days.
  wait_days       int,
  attempts        int  not null default 1,
  sent_event_id   uuid references public.outreach_events(id) on delete set null,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index if not exists email_ai_replies_lead_idx on public.email_ai_replies (lead_id);
create index if not exists email_ai_replies_status_idx on public.email_ai_replies (status, updated_at desc);

alter table public.email_opt_outs enable row level security;
alter table public.email_ai_replies enable row level security;
revoke all on public.email_opt_outs, public.email_ai_replies from anon, authenticated;
grant select on public.email_opt_outs, public.email_ai_replies to authenticated;
grant all on public.email_opt_outs, public.email_ai_replies to service_role;

drop policy if exists email_opt_outs_admin_select on public.email_opt_outs;
create policy email_opt_outs_admin_select on public.email_opt_outs for select to authenticated using (public.is_admin());
drop policy if exists email_ai_replies_admin_select on public.email_ai_replies;
create policy email_ai_replies_admin_select on public.email_ai_replies for select to authenticated using (public.is_admin());

-- First emails and follow-ups go out in the same hour, so each needs its own slot.
alter table public.auto_email_runs add column if not exists kind text not null default 'first';
alter table public.auto_email_runs drop constraint if exists auto_email_runs_kind_check;
alter table public.auto_email_runs add constraint auto_email_runs_kind_check check (kind in ('first', 'follow_up'));
alter table public.auto_email_runs drop constraint if exists auto_email_runs_run_date_slot_hour_tz_key;
alter table public.auto_email_runs drop constraint if exists auto_email_runs_slot_key;
alter table public.auto_email_runs add constraint auto_email_runs_slot_key unique (run_date, slot_hour, tz, kind);

-- First emails: as before, and never to an address that opted out.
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
    and not exists (select 1 from public.email_opt_outs o where o.email = lower(trim(b.email)))
  order by
    case
      when lower(b.mc_status) = 'active' or upper(b.authority_status) = 'ACTIVE' then 0
      when lower(b.mc_status) = 'pending' then 1
      else 2
    end,
    random()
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
    and not exists (select 1 from public.email_opt_outs o where o.email = lower(trim(b.email)))
  group by 1;
$$;

-- Leads whose next follow-up is due now, longest waiting first.
-- p_gaps[n] = days to wait after our nth email. A lead that got more emails than that is done.
-- Any answer (email, text, a call they picked up) or a bounced email ends the follow-ups;
-- only an out-of-office message does not count as an answer.
create or replace function public.auto_email_follow_ups(p_campaign uuid, p_agent uuid, p_gaps int[])
returns table (
  lead_id uuid,
  step int,
  company_name text,
  contact_name text,
  email text,
  mc_number text,
  state text,
  city text,
  subject text,
  message_id text,
  email_references text
)
language sql
stable
security definer
set search_path = public
as $$
  select l.id, mail.n, b.company_name, b.contact_name, lower(trim(last.to_email)), b.mc_number, b.state, b.city,
         last.subject, last.message_id, last.email_references
  from public.leads l
  join public.brokers b on b.id = l.broker_id
  cross join lateral (
    select count(*)::int as n from public.outreach_events e
    where e.lead_id = l.id and e.channel = 'email' and e.direction = 'outbound'
  ) mail
  cross join lateral (
    select e.* from public.outreach_events e
    where e.lead_id = l.id and e.channel = 'email' and e.direction = 'outbound'
    order by e.occurred_at desc
    limit 1
  ) last
  where l.campaign_id = p_campaign
    and l.assigned_agent_id = p_agent
    and l.stage in ('new', 'contacted')
    and coalesce(l.do_not_call, false) = false
    and (l.follow_up_snoozed_until is null or l.follow_up_snoozed_until <= now())
    and mail.n between 1 and cardinality(p_gaps)
    and last.status not in ('failed', 'pending')
    -- Two hours of slack, so an email sent at 9:05 is due at 9:00 three days later.
    and last.occurred_at <= now() - make_interval(days => p_gaps[mail.n]) + interval '2 hours'
    -- Switching this on must not wake up conversations from months ago.
    and last.occurred_at > now() - interval '45 days'
    and last.to_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
    and not exists (select 1 from public.email_opt_outs o where o.email = lower(trim(last.to_email)))
    and not exists (
      select 1 from public.outreach_events r
      where r.lead_id = l.id
        and (
          (r.channel in ('email', 'sms') and r.direction = 'inbound')
          or (r.channel = 'call' and r.status = 'answered')
        )
        and not exists (select 1 from public.email_ai_replies a where a.source_event_id = r.id and a.label = 'auto_reply')
    )
  order by last.occurred_at
  limit 500;
$$;

-- What the AI should write now, oldest first:
--   'reply' = the broker's newest email, which nobody has answered yet
--   'nudge' = our own last email in a conversation that went quiet (p_nudge_gaps[n] = days after our nth email)
-- p_since = when the AI was switched on; older conversations stay as they are.
create or replace function public.email_sales_queue(p_campaign uuid, p_agent uuid, p_since timestamptz, p_nudge_gaps int[])
returns table (
  kind text,
  source_event_id uuid,
  lead_id uuid,
  company_name text,
  contact_name text,
  state text,
  to_email text,
  subject text,
  message_id text,
  email_references text,
  nudge int
)
language sql
stable
security definer
set search_path = public
as $$
  with talk as (
    select l.id as lead_id, b.company_name, b.contact_name, b.state,
           i.id as in_id, i.from_email, i.subject as in_subject, i.message_id as in_message_id,
           i.email_references as in_references, i.occurred_at as in_at,
           o.id as out_id, o.subject as out_subject, o.message_id as out_message_id,
           o.email_references as out_references, o.occurred_at as out_at, o.status as out_status, o.n as out_n
    from public.leads l
    join public.brokers b on b.id = l.broker_id
    -- Their newest email. A bounce is not one.
    cross join lateral (
      select e.* from public.outreach_events e
      where e.lead_id = l.id and e.channel = 'email' and e.direction = 'inbound'
        and e.from_email !~* '(mailer-daemon|postmaster|no-?reply|do-?not-?reply)'
      order by e.occurred_at desc
      limit 1
    ) i
    -- Our newest email after it, and how many we have sent since.
    left join lateral (
      select e.*, count(*) over ()::int as n from public.outreach_events e
      where e.lead_id = l.id and e.channel = 'email' and e.direction = 'outbound'
        and (e.occurred_at > i.occurred_at or e.in_reply_to = i.message_id)
      order by e.occurred_at desc
      limit 1
    ) o on true
    where l.campaign_id = p_campaign
      and l.assigned_agent_id = p_agent
      and l.stage in ('new', 'contacted', 'interested')
      and coalesce(l.do_not_call, false) = false
      and i.occurred_at > p_since
      and not exists (select 1 from public.email_opt_outs x where x.email = lower(trim(i.from_email)))
  )
  select w.kind, w.source_event_id, w.lead_id, w.company_name, w.contact_name, w.state,
         w.to_email, w.subject, w.message_id, w.email_references, w.nudge
  from (
    select 'reply'::text as kind, t.in_id as source_event_id, t.lead_id, t.company_name, t.contact_name, t.state,
           lower(trim(t.from_email)) as to_email, t.in_subject as subject, t.in_message_id as message_id,
           t.in_references as email_references, 0 as nudge, t.in_at as at
    from talk t
    where t.out_id is null
    union all
    select 'nudge', t.out_id, t.lead_id, t.company_name, t.contact_name, t.state,
           lower(trim(t.from_email)), t.out_subject, t.out_message_id, t.out_references, t.out_n, t.out_at
    from talk t
    join public.leads l on l.id = t.lead_id
    where t.out_n between 1 and cardinality(p_nudge_gaps)
      and t.out_status not in ('failed', 'pending')
      and t.out_at <= now() - make_interval(days => p_nudge_gaps[t.out_n])
      and (l.follow_up_snoozed_until is null or l.follow_up_snoozed_until <= now())
      -- An out-of-office message is not a conversation, and one that waits for a person is not the AI's.
      and not exists (
        select 1 from public.email_ai_replies a
        where a.source_event_id = t.in_id and a.label in ('auto_reply', 'stop', 'person')
      )
      and not exists (
        select 1 from public.outreach_events c
        where c.lead_id = t.lead_id and c.occurred_at > t.out_at
          and ((c.channel = 'call' and c.status = 'answered') or (c.channel = 'sms' and c.direction = 'inbound'))
      )
  ) w
  where not exists (
    select 1 from public.email_ai_replies a
    where a.source_event_id = w.source_event_id
      -- One that failed or got stuck is tried again, at most three times.
      and not (a.status in ('failed', 'working') and a.attempts < 3 and a.updated_at < now() - interval '10 minutes')
  )
  order by w.at
  limit 50;
$$;

revoke all on function public.auto_email_follow_ups(uuid, uuid, int[]) from public, anon, authenticated;
revoke all on function public.email_sales_queue(uuid, uuid, timestamptz, int[]) from public, anon, authenticated;
grant execute on function public.auto_email_follow_ups(uuid, uuid, int[]) to service_role;
grant execute on function public.email_sales_queue(uuid, uuid, timestamptz, int[]) to service_role;
