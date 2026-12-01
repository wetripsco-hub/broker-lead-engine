-- Notices can show as a popup, a ticker, or both (popup until read, ticker keeps running). Safe to re-run.
alter table public.agent_notices drop constraint if exists agent_notices_display_check;
alter table public.agent_notices
  add constraint agent_notices_display_check check (display in ('ticker', 'popup', 'both'));
