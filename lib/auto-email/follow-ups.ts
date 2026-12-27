// Automatic follow-ups: the sender's own leads that never answered get up to three more emails in the
// same thread, each with a new reason to answer. Server only, called by the same hourly job as the
// first emails and at the same local hours. The rules for who is due are in auto_email_follow_ups().
import { createAdminClient } from "@/lib/supabase/admin"
import { interpolate } from "@/lib/email/resend"
import { followUpSubject } from "@/lib/follow-up/compute"
import {
  claimSlot,
  fiveAtATime,
  finishSlot,
  leadVars,
  loadSettings,
  shareOfSlot,
  tzForState,
  zonesInSlot,
  type Admin,
  type AutoEmailSettings,
  type SlotResult,
} from "./index"
import { sendLeadEmail } from "./send-lead-email"
import { withFooter } from "./texts"

export interface DueFollowUp {
  lead_id: string
  /** How many emails they already got: 1 = the first follow-up is next. */
  step: number
  company_name: string
  contact_name: string | null
  email: string
  mc_number: string | null
  state: string | null
  city: string | null
  subject: string | null
  message_id: string | null
  email_references: string | null
}

export async function dueFollowUps(admin: Admin, s: AutoEmailSettings): Promise<DueFollowUp[]> {
  if (!s.senderAgentId) return []
  const { data, error } = await (admin as any).rpc("auto_email_follow_ups", {
    p_campaign: s.campaignId,
    p_agent: s.senderAgentId,
    p_gaps: s.followUps.steps.map((x) => x.days),
  })
  if (error) throw new Error(error.message)
  return (data ?? []) as DueFollowUp[]
}

export async function runFollowUps(now = new Date()): Promise<{ ok: boolean; reason?: string; slots: SlotResult[] }> {
  const admin = createAdminClient()
  const s = await loadSettings()
  if (!s.enabled || !s.followUps.enabled) return { ok: true, reason: "off", slots: [] }
  if (!s.senderAgentId) return { ok: false, reason: "no sender chosen", slots: [] }
  const zones = zonesInSlot(now, s)
  if (zones.length === 0) return { ok: true, slots: [] }

  const due = await dueFollowUps(admin, s)
  const { data: agent } = await (admin.from("agents") as any).select("name").eq("id", s.senderAgentId).maybeSingle()

  const slots: SlotResult[] = []
  for (const slot of zones) {
    const waiting = due.filter((d) => tzForState(d.state) === slot.tz)
    const budget = shareOfSlot(s.followUps.perSlot, waiting.length, due.length)
    if (budget === 0 || !(await claimSlot(admin, slot, "follow_up", budget))) continue

    const result: SlotResult = { tz: slot.tz, hour: slot.hour, planned: budget, sent: 0, failed: 0 }
    await fiveAtATime(waiting.slice(0, budget), async (d) => {
      const { error } = await sendLeadEmail(admin, {
        leadId: d.lead_id,
        agentId: s.senderAgentId!,
        to: d.email,
        subject: followUpSubject(d.subject ?? "your brokerage"),
        body: withFooter(interpolate(s.followUps.steps[d.step - 1].body, leadVars(d, (agent as { name: string } | null)?.name ?? ""))),
        thread: { messageId: d.message_id, references: d.email_references },
        tracked: true,
      })
      if (error) {
        result.failed++
        result.note = error
      } else result.sent++
    })
    await finishSlot(admin, slot, "follow_up", result)
    slots.push(result)
  }
  return { ok: true, slots }
}
