-- Admin notices to agents (ticker / popup, optional temporary call stop), script practice
-- attempts, and a mic rating. Safe to re-run.
--
-- - agent_notices: admin writes, the agent reads only their own. Acknowledging and all writes
--   go through server actions (service role).
-- - practice_attempts: written only by the server (it re-scores the transcript); agent reads own.
-- - notice_templates: the admin's saved quick messages (admin only).

-- ── Notices ──────────────────────────────────────────────────────────────────
create table if not exists public.agent_notices (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  title text not null default 'Notice from admin',
  message text not null,
  -- ticker = scrolling banner on every page; popup = must click "I have read this".
  display text not null default 'ticker' check (display in ('ticker', 'popup')),
  -- Calls stop (outbound calls only). Either until a time, or until training is done.
  block_calls boolean not null default false,
  block_until timestamptz,
  block_until_training boolean not null default false,
  -- Training that lifts a training block: script sections to pass (ids from lib/call-script) and/or a fresh mic check.
  required_sections text[] not null default '{}',
  require_mic boolean not null default false,
  created_at timestamptz not null default now(),
  acknowledged_at timestamptz,
  -- Admin withdrew the notice.
  ended_at timestamptz,
  -- Admin switched calls back on early.
  block_lifted_at timestamptz,
  constraint agent_notices_block_has_end check (not block_calls or block_until is not null or block_until_training)
);
create index if not exists agent_notices_agent_idx on public.agent_notices (agent_id, created_at desc);

create table if not exists public.notice_templates (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  title text not null,
  message text not null,
  created_at timestamptz not null default now()
);

insert into public.notice_templates (name, title, message) values
  ('Mic quality', 'Microphone quality',
   'Quality control found that your microphone quality is not good enough: brokers cannot hear you clearly. Change your microphone (use a headset), then pass the Mic check again.'),
  ('Voice clarity', 'Voice clarity',
   'Quality control says clients are not understanding you. Speak slowly and clearly, learn the script, and pass the Script practice test.'),
  ('Learn the script', 'Learn your script',
   'Do not read the script flat: learn it. Practise on the Script practice page until you pass every part.')
on conflict (name) do nothing;

-- ── Practice attempts ───────────────────────────────────────────────────────
create table if not exists public.practice_attempts (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references public.agents(id) on delete cascade,
  section_id text not null,
  item_id text not null,
  accuracy numeric(5,4) not null check (accuracy >= 0 and accuracy <= 1),
  words_total integer not null,
  words_matched integer not null,
  wpm numeric(6,1),
  long_pauses integer not null default 0,
  duration_sec numeric(7,1) not null,
  mic_db real,
  mic_rating text check (mic_rating in ('good', 'okay', 'poor')),
  passed boolean not null,
  transcript text,
  created_at timestamptz not null default now()
);
create index if not exists practice_attempts_agent_idx on public.practice_attempts (agent_id, created_at desc);

-- ── Mic rating on the agent (Good / Okay / Poor) ────────────────────────────
alter table public.agents
  add column if not exists mic_rating text,
  add column if not exists mic_rated_at timestamptz;
alter table public.agents drop constraint if exists agents_mic_rating_check;
alter table public.agents add constraint agents_mic_rating_check check (mic_rating is null or mic_rating in ('good', 'okay', 'poor'));

-- Agents may update their own agents row, so keep the mic result columns server-only
-- (the mic pass can lift a call stop; it must not be self-set through the API).
create or replace function public.guard_agent_mic_columns()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null or public.is_admin() then
    return new;
  end if;
  if new.mic_checked_at is distinct from old.mic_checked_at
     or new.mic_speech_db is distinct from old.mic_speech_db
     or new.mic_noise_db is distinct from old.mic_noise_db
     or new.mic_rating is distinct from old.mic_rating
     or new.mic_rated_at is distinct from old.mic_rated_at then
    raise exception 'Mic results are set by the server';
  end if;
  return new;
end;
$$;
drop trigger if exists agents_guard_mic on public.agents;
create trigger agents_guard_mic
  before update on public.agents
  for each row execute function public.guard_agent_mic_columns();

-- ── RLS ──────────────────────────────────────────────────────────────────────
alter table public.agent_notices enable row level security;
alter table public.notice_templates enable row level security;
alter table public.practice_attempts enable row level security;

drop policy if exists "agent_notices_select" on public.agent_notices;
create policy "agent_notices_select" on public.agent_notices
  for select using (public.is_admin() or agent_id = public.current_agent_id());
drop policy if exists "agent_notices_admin_write" on public.agent_notices;
create policy "agent_notices_admin_write" on public.agent_notices
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "notice_templates_admin_all" on public.notice_templates;
create policy "notice_templates_admin_all" on public.notice_templates
  for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "practice_attempts_select" on public.practice_attempts;
create policy "practice_attempts_select" on public.practice_attempts
  for select using (public.is_admin() or agent_id = public.current_agent_id());
drop policy if exists "practice_attempts_admin_write" on public.practice_attempts;
create policy "practice_attempts_admin_write" on public.practice_attempts
  for all using (public.is_admin()) with check (public.is_admin());
