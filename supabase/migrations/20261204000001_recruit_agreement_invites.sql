-- Agreement sent from a recruit's email thread: track the invite, a "not signing"
-- answer, and which recruit a signature belongs to. Safe to re-run.
-- The existing admin-only RLS on recruits and the closed agent_agreements table
-- cover these columns; the public pages write them through the server only.

alter table public.recruits add column if not exists agreement_token uuid;
alter table public.recruits add column if not exists agreement_sent_at timestamptz;
alter table public.recruits add column if not exists agreement_declined_at timestamptz;
alter table public.recruits add column if not exists agreement_decline_reason text;
create unique index if not exists recruits_agreement_token_key on public.recruits (agreement_token) where agreement_token is not null;

alter table public.agent_agreements add column if not exists recruit_id uuid references public.recruits(id) on delete set null;
create index if not exists agent_agreements_recruit_idx on public.agent_agreements (recruit_id);
