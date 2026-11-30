-- Admin's private 1-5 star rating of a call (Call Reviews page). Agents can never see it:
-- RLS is admin-only for every action.
create table if not exists public.call_ratings (
  event_id uuid primary key references public.outreach_events(id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  note text,
  rated_by uuid,
  rated_at timestamptz not null default now()
);

alter table public.call_ratings enable row level security;
revoke all on public.call_ratings from anon;

create policy call_ratings_admin_select on public.call_ratings for select to authenticated using (public.is_admin());
create policy call_ratings_admin_insert on public.call_ratings for insert to authenticated with check (public.is_admin());
create policy call_ratings_admin_update on public.call_ratings for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy call_ratings_admin_delete on public.call_ratings for delete to authenticated using (public.is_admin());
