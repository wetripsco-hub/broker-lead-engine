// Automatic first emails: a few per slot, at the broker's own local time.
// Server only. Called hourly by the cron route; every (local date, hour, timezone)
// slot is claimed in auto_email_runs before sending, so a repeat call does nothing.
import { createAdminClient } from "@/lib/supabase/admin"
import { interpolate } from "@/lib/email/resend"
import { sendEmail, fromAddress } from "@/lib/email/send"
import { generateMessageId, replyToAddress } from "@/lib/email/message-id"
import { buildTrackedEmailHtml } from "@/lib/email/tracking"
import { DEFAULT_CAMPAIGN_ID } from "@/lib/campaigns"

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
}

export const DEFAULT_SETTINGS: AutoEmailSettings = {
  enabled: false,
  templateId: null,
  perSlot: 25,
  hours: [9, 15],
  campaignId: DEFAULT_CAMPAIGN_ID,
  senderAgentId: null,
  skipWeekends: true,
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
  for (const tz of Object.keys(TZ_STATES)) {
    const { date, hour, weekday } = localParts(now, tz)
    if (!s.hours.includes(hour)) continue
    if (s.skipWeekends && (weekday === 0 || weekday === 6)) continue
    const waiting = pendingByTz.get(tz) ?? 0
    if (waiting === 0 || totalPending === 0) continue

    // Claim the slot first: the unique key makes a second call a no-op.
    const budget = Math.min(waiting, Math.max(1, Math.round((s.perSlot * waiting) / totalPending)))
    const { error: claimErr } = await (admin.from("auto_email_runs") as any).insert({ run_date: date, slot_hour: hour, tz, planned: budget })
    if (claimErr) continue

    const states = TZ_STATES[tz]
    const { data: candRaw } = await (admin as any).rpc("auto_email_candidates", {
      p_campaign: s.campaignId,
      p_states: states,
      p_include_blank: tz === DEFAULT_FALLBACK_TZ,
      p_limit: budget,
    })
    const cands = ((candRaw ?? []) as Candidate[]).slice(0, budget)

    let sent = 0
    let failed = 0
    let note: string | undefined
    const sendOne = async (c: Candidate) => {
      const agentId = c.assigned_agent_id ?? s.senderAgentId
      if (!agentId) {
        note = "a lead had no agent and no default sender is set"
        failed++
        return
      }
      const vars: Record<string, string> = {
        company_name: c.company_name,
        contact_name: c.contact_name ?? c.company_name,
        mc_number: c.mc_number ?? "",
        state: c.state ?? "",
        city: c.city ?? "",
        agent_name: agentName.get(agentId) ?? "",
      }
      const subject = interpolate(tpl.subject, vars)
      const body = interpolate(tpl.body, vars)
      const from = fromAddress()
      const rfcMessageId = generateMessageId(from)

      const { data: ev, error: insErr } = await (admin.from("outreach_events") as any)
        .insert({
          lead_id: c.lead_id,
          agent_id: agentId,
          channel: "email",
          direction: "outbound",
          status: "pending",
          subject,
          message_body: body,
          from_email: from,
          to_email: c.email.toLowerCase(),
          message_id: rfcMessageId,
        })
        .select("id")
        .single()
      if (insErr || !ev) {
        failed++
        note = insErr?.message
        return
      }
      const eventId = (ev as { id: string }).id
      const { id: providerId, error: sendErr } = await sendEmail({
        to: c.email,
        subject,
        text: body,
        html: buildTrackedEmailHtml(body, eventId),
        messageId: rfcMessageId,
        replyTo: replyToAddress(),
      })
      await (admin.from("outreach_events") as any)
        .update({ status: sendErr ? "failed" : "sent", external_id: providerId, send_error: sendErr })
        .eq("id", eventId)
      if (sendErr) {
        failed++
        note = sendErr
      } else {
        sent++
        // Candidates are unassigned leads: the sender now owns the follow-up.
        await (admin.from("leads") as any).update({ assigned_agent_id: agentId }).eq("id", c.lead_id).is("assigned_agent_id", null)
      }
    }
    // A few at a time: 25 one-by-one SMTP sends could outlast the 60 s function limit.
    for (let i = 0; i < cands.length; i += 5) await Promise.all(cands.slice(i, i + 5).map(sendOne))

    await (admin.from("auto_email_runs") as any).update({ sent, failed, note: note ?? null }).eq("run_date", date).eq("slot_hour", hour).eq("tz", tz)
    slots.push({ tz, hour, planned: budget, sent, failed, note })
  }
  return { ok: true, slots }
}
