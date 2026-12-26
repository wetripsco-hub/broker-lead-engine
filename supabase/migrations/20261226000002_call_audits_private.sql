-- Call audits move from a column on outreach_events, which agents can read and change on their
-- own leads, to a table only the admin can use (same rules as call_ratings).
create table if not exists public.call_audits (
  event_id uuid primary key references public.outreach_events(id) on delete cascade,
  audit jsonb not null,
  audited_at timestamptz not null default now()
);

alter table public.call_audits enable row level security;
revoke all on public.call_audits from anon, authenticated;
grant select, insert, update, delete on public.call_audits to authenticated;

create policy call_audits_admin_select on public.call_audits for select to authenticated using (public.is_admin());
create policy call_audits_admin_insert on public.call_audits for insert to authenticated with check (public.is_admin());
create policy call_audits_admin_update on public.call_audits for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy call_audits_admin_delete on public.call_audits for delete to authenticated using (public.is_admin());

-- Nothing is lost if an audit was saved before this ran.
insert into public.call_audits (event_id, audit)
  select id, ai_audit from public.outreach_events where ai_audit is not null
  on conflict (event_id) do nothing;

alter table public.outreach_events drop column ai_audit;
