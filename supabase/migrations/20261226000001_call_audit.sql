-- Audit of a finished call (score, checks, better lines, next step), written by the admin's
-- "Audit this call". Adds one empty column: existing rows, outcomes and access rules are not changed.
alter table public.outreach_events add column if not exists ai_audit jsonb;

comment on column public.outreach_events.ai_audit is
  'Call audit from the AI (see lib/copilot/audit.ts). Null = not audited.';
