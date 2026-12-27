// Automatic first emails: a few per slot, at the broker's own local time.
// Server only. Called hourly by the cron route; every (local date, hour, timezone)
// slot is claimed in auto_email_runs before sending, so a repeat call does nothing.
import { createAdminClient } from "@/lib/supabase/admin"
import { interpolate } from "@/lib/email/resend"
import { DEFAULT_CAMPAIGN_ID } from "@/lib/campaigns"
import { sendLeadEmail } from "./send-lead-email"
import { DEFAULT_FOLLOW_UPS } from "./texts"

export const AUTO_EMAIL_KEY = "auto_email"
export const DEFAULT_FALLBACK_TZ = "America/New_York"

export interface AutoEmailSettings {
  enabled: boolean
  templateId: string | null
  /** Emails per slot, shared across timezones. */
  perSlot: number
  /** Local hours (0-23) at which a slot fires. */
  hours: number[]
  campaignId: string
  /** Sender used when a lead has no assigned agent. */
  senderAgentId: string | null
  skipWeekends: boolean
  /** Emails to the sender's own leads that did not answer, in the same thread and at the same hours. */
  followUps: { enabled: boolean; perSlot: number; steps: FollowUpStep[] }
  /** The AI that answers brokers who write back. `since` = when it was switched on. */
  replies: { mode: ReplyMode; since: string | null }
}

export interface FollowUpStep {
  /** Days to wait after the email before it. */
  days: number
  body: string
}
export type ReplyMode = "off" | "draft" | "send"

export const DEFAULT_SETTINGS: AutoEmailSettings = {
  enabled: false,
  templateId: null,
  perSlot: 25,
  hours: [9, 15],
  campaignId: DEFAULT_CAMPAIGN_ID,
  senderAgentId: null,
  skipWeekends: true,
  followUps: { enabled: false, perSlot: 10, steps: DEFAULT_FOLLOW_UPS },
  replies: { mode: "off", since: null },
}

const wholeNumber = (v: unknown, min: number, max: number, fallback: number) => {
  const n = Math.floor(Number(v))
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback
}

function normalizeFollowUps(raw: unknown): AutoEmailSettings["followUps"] {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<AutoEmailSettings["followUps"]>
  const steps = (Array.isArray(r.steps) ? r.steps : [])
    .filter((s) => typeof s?.body === "string" && s.body.trim())
    .slice(0, 5)
    .map((s) => ({ days: wholeNumber(s.days, 1, 60, 3), body: s.body.replace(/\r\n/g, "\n").trim().slice(0, 3000) }))
  return {
    enabled: r.enabled === true,
    perSlot: wholeNumber(r.perSlot, 0, 50, DEFAULT_SETTINGS.followUps.perSlot),
    steps: steps.length ? steps : DEFAULT_FOLLOW_UPS,
  }
}

function normalizeReplies(raw: unknown): AutoEmailSettings["replies"] {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<AutoEmailSettings["replies"]>
  return {
    mode: r.mode === "draft" || r.mode === "send" ? r.mode : "off",
    since: typeof r.since === "string" && !Number.isNaN(Date.parse(r.since)) ? r.since : null,
  }
}

export function normalizeSettings(raw: unknown): AutoEmailSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<AutoEmailSettings>
  const hours = Array.isArray(r.hours)
    ? [...new Set(r.hours.map(Number).filter((h) => Number.isInteger(h) && h >= 0 && h <= 23))].sort((a, b) => a - b)
    : DEFAULT_SETTINGS.hours
  const per = Math.floor(Number(r.perSlot))
  return {
    enabled: r.enabled === true,
    templateId: typeof r.templateId === "string" && r.templateId ? r.templateId : null,
    perSlot: Number.isFinite(per) ? Math.min(Math.max(per, 0), 100) : DEFAULT_SETTINGS.perSlot,
    hours: hours.length ? hours : DEFAULT_SETTINGS.hours,
    campaignId: typeof r.campaignId === "string" && r.campaignId ? r.campaignId : DEFAULT_CAMPAIGN_ID,
    senderAgentId: typeof r.senderAgentId === "string" && r.senderAgentId ? r.senderAgentId : null,
    skipWeekends: r.skipWeekends !== false,
    followUps: normalizeFollowUps(r.followUps),
    replies: normalizeReplies(r.replies),
  }
}

const TZ_STATES: Record<string, string[]> = {
  "America/New_York": [
    "CT", "DE", "DC", "FL", "GA", "IN", "KY", "ME", "MD", "MA", "MI", "NH", "NJ", "NY", "NC", "OH", "PA", "RI", "SC",
    "VT", "VA", "WV", "ON", "QC", "NS", "PE", "NB", "NL", "PR",
  ],
  "America/Chicago": ["AL", "AR", "IL", "IA", "KS", "LA", "MN", "MS", "MO", "NE", "ND", "OK", "SD", "TN", "TX", "WI", "MB", "SK"],
  "America/Denver": ["CO", "ID", "MT", "NM", "UT", "WY", "AB"],
  "America/Phoenix": ["AZ"],
  "America/Los_Angeles": ["CA", "NV", "OR", "WA", "BC"],
  "America/Anchorage": ["AK"],
  "Pacific/Honolulu": ["HI"],
}

const STATE_TO_TZ = new Map<string, string>()
for (const [tz, states] of Object.entries(TZ_STATES)) for (const s of states) STATE_TO_TZ.set(s, tz)

/** Timezone for a state code. Unknown or blank states use the fallback (Eastern). */
export function tzForState(state: string | null | undefined): string {
  return STATE_TO_TZ.get((state ?? "").trim().toUpperCase()) ?? DEFAULT_FALLBACK_TZ
}

export function localParts(now: Date, tz: string): { date: string; hour: number; weekday: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hour12: false,
    weekday: "short",
  }).formatToParts(now)
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ""
  const hour = Number(get("hour")) % 24
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"))
  return { date: `${get("year")}-${get("month")}-${get("day")}`, hour, weekday }
}

/** Timezones where one of the chosen local hours has just started. */
export function zonesInSlot(now: Date, s: Pick<AutoEmailSettings, "hours" | "skipWeekends">) {
  return Object.keys(TZ_STATES)
    .map((tz) => ({ tz, ...localParts(now, tz) }))
    .filter((z) => s.hours.includes(z.hour) && !(s.skipWeekends && (z.weekday === 0 || z.weekday === 6)))
}

/** One timezone's fair share of the emails for a slot: at least one, never more than are waiting. */
export function shareOfSlot(perSlot: number, waiting: number, total: number): number {
  return waiting > 0 && total > 0 && perSlot > 0 ? Math.min(waiting, Math.max(1, Math.round((perSlot * waiting) / total))) : 0
}

/** Claims a slot. False = it has already been done. */
export async function claimSlot(admin: Admin, slot: { date: string; hour: number; tz: string }, kind: "first" | "follow_up", planned: number) {
  const { error } = await (admin.from("auto_email_runs") as any).insert({ run_date: slot.date, slot_hour: slot.hour, tz: slot.tz, kind, planned })
  return !error
}

export async function finishSlot(
  admin: Admin,
  slot: { date: string; hour: number; tz: string },
  kind: "first" | "follow_up",
  result: { sent: number; failed: number; note?: string },
) {
  await (admin.from("auto_email_runs") as any)
    .update({ sent: result.sent, failed: result.failed, note: result.note ?? null })
    .eq("run_date", slot.date)
    .eq("slot_hour", slot.hour)
    .eq("tz", slot.tz)
    .eq("kind", kind)
}

/** A few at a time: 25 one-by-one SMTP sends could outlast the 60 s function limit. */
export async function fiveAtATime<T>(items: T[], run: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += 5) await Promise.all(items.slice(i, i + 5).map(run))
}

export type Admin = ReturnType<typeof createAdminClient>

export interface SlotResult {
  tz: string
  hour: number
  planned: number
  sent: number
  failed: number
  note?: string
}

export async function loadSettings(): Promise<AutoEmailSettings> {
  const { data } = await (createAdminClient().from("app_settings") as any).select("value").eq("key", AUTO_EMAIL_KEY).maybeSingle()
  return normalizeSettings(data?.value)
}

type Candidate = {
  lead_id: string
  assigned_agent_id: string | null
  company_name: string
  contact_name: string | null
  email: string
  mc_number: string | null
  state: string | null
  city: string | null
}

/** The {{merge_tags}} of the email templates. */
export function leadVars(c: Omit<Candidate, "lead_id" | "assigned_agent_id" | "email">, agent: string): Record<string, string> {
  return {
    company_name: c.company_name,
    contact_name: c.contact_name ?? c.company_name,
    mc_number: c.mc_number ?? "",
    state: c.state ?? "",
    city: c.city ?? "",
    agent_name: agent,
  }
}

export async function runAutoEmail(now = new Date()): Promise<{ ok: boolean; reason?: string; slots: SlotResult[] }> {
  const admin = createAdminClient()
  const s = await loadSettings()
  if (!s.enabled) return { ok: true, reason: "off", slots: [] }
  if (!s.templateId) return { ok: false, reason: "no template chosen", slots: [] }
  if (s.perSlot <= 0) return { ok: true, reason: "per-slot is 0", slots: [] }

  const { data: tplRaw } = await (admin.from("email_templates") as any).select("subject, body").eq("id", s.templateId).maybeSingle()
  const tpl = tplRaw as { subject: string; body: string } | null
  if (!tpl) return { ok: false, reason: "template not found", slots: [] }

  const { data: agentsRaw } = await (admin.from("agents") as any).select("id, name")
  const agentName = new Map<string, string>(((agentsRaw ?? []) as Array<{ id: string; name: string }>).map((a) => [a.id, a.name]))

  // Waiting leads per timezone, used to split the slot's budget fairly.
  const { data: pendRaw } = await (admin as any).rpc("auto_email_pending_by_state", { p_campaign: s.campaignId })
  const pendingByTz = new Map<string, number>()
  for (const r of (pendRaw ?? []) as Array<{ state: string; n: number }>) {
    const tz = tzForState(r.state)
    pendingByTz.set(tz, (pendingByTz.get(tz) ?? 0) + Number(r.n))
  }
  const totalPending = [...pendingByTz.values()].reduce((a, b) => a + b, 0)

  const slots: SlotResult[] = []
  for (const slot of zonesInSlot(now, s)) {
    const { tz, hour } = slot
    const budget = shareOfSlot(s.perSlot, pendingByTz.get(tz) ?? 0, totalPending)
    // Claim the slot first: the unique key makes a second call a no-op.
    if (budget === 0 || !(await claimSlot(admin, slot, "first", budget))) continue

    const { data: candRaw } = await (admin as any).rpc("auto_email_candidates", {
      p_campaign: s.campaignId,
      p_states: TZ_STATES[tz],
      p_include_blank: tz === DEFAULT_FALLBACK_TZ,
      p_limit: budget,
    })

    const result: SlotResult = { tz, hour, planned: budget, sent: 0, failed: 0 }
    await fiveAtATime(((candRaw ?? []) as Candidate[]).slice(0, budget), async (c) => {
      const agentId = c.assigned_agent_id ?? s.senderAgentId
      if (!agentId) {
        result.note = "a lead had no agent and no default sender is set"
        result.failed++
        return
      }
      const vars = leadVars(c, agentName.get(agentId) ?? "")
      const { error } = await sendLeadEmail(admin, {
        leadId: c.lead_id,
        agentId,
        to: c.email,
        subject: interpolate(tpl.subject, vars),
        body: interpolate(tpl.body, vars),
        tracked: true,
      })
      if (error) {
        result.failed++
        result.note = error
        return
      }
      result.sent++
      // Candidates are unassigned leads: the sender now owns the follow-up.
      await (admin.from("leads") as any).update({ assigned_agent_id: agentId }).eq("id", c.lead_id).is("assigned_agent_id", null)
    })
    await finishSlot(admin, slot, "first", result)
    slots.push(result)
  }
  return { ok: true, slots }
}
