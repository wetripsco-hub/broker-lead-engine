-- Campaigns: each brand we call for (Loadlinkers today, others later) has its own leads,
-- calling script and caller number. Every existing lead belongs to Loadlinkers and nothing
-- about how Loadlinkers works changes.
--
-- Additive: one new table, a campaign column on leads (existing rows get the default campaign
-- automatically) and on brokers, and the MC-or-DOT rule on brokers is relaxed for campaign brokers.

create table if not exists public.campaigns (
  id            uuid primary key default gen_random_uuid(),
  name          text not null,
  -- Number calls and texts go out from, E.164. Null = the company default number from the
  -- environment (what every call used before campaigns existed).
  caller_number text,
  -- Plain-text call script for this campaign. Null = the built-in Loadlinkers script.
  script        text,
  is_default    boolean not null default false,
  created_at    timestamptz not null default now(),
  constraint campaigns_caller_number_format check (caller_number is null or caller_number ~ '^\+[1-9][0-9]{6,14}$'),
  constraint campaigns_name_not_blank check (btrim(name) <> '')
);

create unique index if not exists campaigns_one_default on public.campaigns (is_default) where is_default;
create unique index if not exists campaigns_name_key on public.campaigns (lower(name));

insert into public.campaigns (id, name, is_default)
values ('00000000-0000-4000-8000-000000000001', 'Loadlinkers', true)
on conflict (id) do nothing;

alter table public.campaigns enable row level security;

-- Everyone signed in can read (agents need the name, number and script of the campaign their
-- lead belongs to); only admins change them.
drop policy if exists "campaigns_select" on public.campaigns;
drop policy if exists "campaigns_insert" on public.campaigns;
drop policy if exists "campaigns_update" on public.campaigns;
drop policy if exists "campaigns_delete" on public.campaigns;
create policy "campaigns_select" on public.campaigns for select using (auth.uid() is not null);
create policy "campaigns_insert" on public.campaigns for insert with check (public.is_admin());
create policy "campaigns_update" on public.campaigns for update using (public.is_admin());
create policy "campaigns_delete" on public.campaigns for delete using (public.is_admin() and not is_default);

-- New leads (daily ingestion, manual add) keep landing in Loadlinkers unless a campaign is
-- given, so nothing that creates leads today needs to change.
alter table public.leads
  add column if not exists campaign_id uuid not null
    default '00000000-0000-4000-8000-000000000001'
    references public.campaigns(id) on delete restrict;

create index if not exists leads_campaign_id_idx on public.leads (campaign_id);

-- A lead is created automatically for every new broker (trigger on_broker_inserted). Brokers
-- imported for a campaign carry that campaign here so their lead is created in it directly.
-- Null (every broker that exists today, and the daily FMCSA ingestion) = Loadlinkers.
alter table public.brokers
  add column if not exists campaign_id uuid references public.campaigns(id) on delete restrict;

-- Brokers used to need an MC or DOT number. Companies imported for a campaign only have a
-- name, email and phone, so a campaign broker is allowed without them. Every existing row
-- already satisfies the old rule, so it satisfies this one too.
alter table public.brokers drop constraint if exists brokers_mc_or_dot_check;
alter table public.brokers
  add constraint brokers_mc_or_dot_check
  check (mc_number is not null or dot_number is not null or campaign_id is not null);

create or replace function public.create_lead_for_new_broker()
returns trigger language plpgsql security definer as $$
begin
  insert into public.leads (broker_id, stage, campaign_id)
  values (new.id, 'new', coalesce(new.campaign_id, '00000000-0000-4000-8000-000000000001'::uuid))
  on conflict do nothing;
  return new;
end;
$$;
