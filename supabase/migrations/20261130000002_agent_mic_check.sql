-- Agents must pass a microphone check (valid 7 days) before they can place a call.
-- null = never passed. Written only by the server after a passing test.
alter table public.agents
  add column if not exists mic_checked_at timestamptz,
  add column if not exists mic_speech_db real,
  add column if not exists mic_noise_db real;
