// The AI answers brokers who write back, and writes once or twice more when they go quiet.
// Server only. Runs after every inbox sync. Only the auto email sender's own leads in the auto email's
// campaign (see email_sales_queue()). Uses Gemini: the Claude login is for the admin's own computer only.
import { createAdminClient } from "@/lib/supabase/admin"
import { failureText, generateJson } from "@/lib/copilot/llm"
import { followUpSubject } from "@/lib/follow-up/compute"
import { loadSettings, localParts, tzForState, type Admin, type AutoEmailSettings } from "./index"
import { NUDGES, parseReply, replyRequest, whyNotSend, type ReplyJob, type TalkEmail } from "./reply-writer"
import { sendLeadEmail } from "./send-lead-email"
import { isAutomatic, saysStop, withFooter } from "./texts"

/** Days of silence before the first and the second extra email. */
const NUDGE_GAPS = [3, 5]
/** Two robots writing to each other must not go on forever. */
const MAX_A_DAY = 3
const MAX_IN_ALL = 10
const RETRY_AFTER_MS = 10 * 60_000

interface QueueRow {
  kind: "reply" | "nudge"
  source_event_id: string
  lead_id: string
  company_name: string
  contact_name: string | null
  state: string | null
  to_email: string
  subject: string | null
  message_id: string | null
  email_references: string | null
  nudge: number
}

/** Answers go out from early morning to evening, extra emails in office hours, all at the broker's time. */
export function goodTime(kind: "reply" | "nudge", mode: "draft" | "send", state: string | null, now: Date): boolean {
  const { hour, weekday } = localParts(now, tzForState(state))
  if (kind === "nudge") return weekday >= 1 && weekday <= 5 && hour >= 8 && hour < 17
  return mode === "draft" || (hour >= 7 && hour < 21)
}

/** Takes the job. Null = another run has it, or it is done. */
async function claim(admin: Admin, q: QueueRow): Promise<string | null> {
  const rows = () => admin.from("email_ai_replies") as any
  const { data, error } = await rows().insert({ source_event_id: q.source_event_id, lead_id: q.lead_id, kind: q.kind }).select("id").single()
  if (!error) return data.id
  if (error.code !== "23505") throw new Error(error.message)
  // Only one that failed or got stuck may be taken over, by the same rule as in email_sales_queue().
  // Without it, two runs at the same moment would both answer.
  const { data: old } = await rows().select("id, attempts, updated_at").eq("source_event_id", q.source_event_id).single()
  if (old.attempts >= 3 || Date.parse(old.updated_at) > Date.now() - RETRY_AFTER_MS) return null
  const { data: again } = await rows()
    .update({ status: "working", attempts: old.attempts + 1, updated_at: new Date().toISOString() })
    .eq("id", old.id)
    .eq("updated_at", old.updated_at)
    .in("status", ["failed", "working"])
    .select("id")
  return again?.[0]?.id ?? null
}

export async function conversation(admin: Admin, leadId: string): Promise<TalkEmail[]> {
  const { data, error } = await (admin.from("outreach_events") as any)
    .select("direction, message_body, occurred_at, status")
    .eq("lead_id", leadId)
    .eq("channel", "email")
    .neq("status", "failed")
    .order("occurred_at", { ascending: false })
    .limit(8)
  if (error) throw new Error(error.message)
  return ((data ?? []) as Array<{ direction: string; message_body: string | null; occurred_at: string }>)
    .reverse()
    .map((e) => ({ from: e.direction === "inbound" ? "broker" : "us", at: e.occurred_at, text: e.message_body ?? "" }))
}

export async function stopEmails(admin: Admin, email: string, leadId: string, reason: string) {
  const { error } = await (admin.from("email_opt_outs") as any).upsert({ email: email.trim().toLowerCase(), lead_id: leadId, reason }, { onConflict: "email", ignoreDuplicates: true })
  if (error) throw new Error(error.message)
}

/** "Write to me in March": the lead rests until then, for the AI and in the follow-up list. */
export async function restLead(admin: Admin, leadId: string, days: number | null) {
  if (!days) return
  await (admin.from("leads") as any).update({ follow_up_snoozed_until: new Date(Date.now() + days * 86_400_000).toISOString() }).eq("id", leadId)
}

async function tooMany(admin: Admin, leadId: string): Promise<boolean> {
  const { data } = await (admin.from("email_ai_replies") as any).select("updated_at").eq("lead_id", leadId).eq("status", "sent").limit(MAX_IN_ALL)
  const sent = (data ?? []) as Array<{ updated_at: string }>
  return sent.length >= MAX_IN_ALL || sent.filter((r) => Date.parse(r.updated_at) > Date.now() - 86_400_000).length >= MAX_A_DAY
}

async function handle(admin: Admin, s: AutoEmailSettings, agent: string, q: QueueRow, id: string) {
  const save = async (fields: Record<string, unknown>) => {
    const { error } = await (admin.from("email_ai_replies") as any).update({ ...fields, updated_at: new Date().toISOString() }).eq("id", id)
    if (error) throw new Error(error.message)
  }
  try {
    const emails = await conversation(admin, q.lead_id)
    if (q.kind === "reply") {
      // They wrote again: an answer to their older email is no longer right.
      await (admin.from("email_ai_replies") as any)
        .update({ status: "skipped", note: "They wrote again.", updated_at: new Date().toISOString() })
        .eq("lead_id", q.lead_id)
        .in("status", ["draft", "failed"])
        .neq("id", id)
      const { data: ev } = await (admin.from("outreach_events") as any).select("message_body").eq("id", q.source_event_id).single()
      const theirs = (ev as { message_body: string | null } | null)?.message_body ?? ""
      if (isAutomatic(q.subject, q.to_email)) return await save({ status: "skipped", label: "auto_reply", summary: "Automatic answer." })
      if (saysStop(theirs)) {
        await stopEmails(admin, q.to_email, q.lead_id, "They answered no.")
        return await save({ status: "skipped", label: "stop", summary: "They said no. They get no more email." })
      }
    }

    const job: ReplyJob = {
      kind: q.kind,
      nudge: q.nudge,
      company: q.company_name,
      contact: q.contact_name,
      state: q.state,
      agent,
      emails,
      today: new Date().toISOString().slice(0, 10),
    }
    const r = parseReply(await generateJson<unknown>(replyRequest(job)))
    const found = { label: r.label, summary: r.summary, draft: r.email || null, wait_days: r.waitDays }
    if (r.label === "auto_reply") return await save({ ...found, status: "skipped" })
    if (r.label === "stop") {
      await stopEmails(admin, q.to_email, q.lead_id, r.summary || "They asked us to stop.")
      return await save({ ...found, status: "skipped" })
    }

    const why = r.email ? whyNotSend(r.email) : ["the AI left the text to you"]
    if (r.label === "person") why.unshift("this one needs you")
    if (s.replies.mode === "send" && (await tooMany(admin, q.lead_id))) why.push("the AI has already written to them many times")
    if (s.replies.mode !== "send" || why.length) {
      return await save({ ...found, status: "draft", note: why.length ? `Please check: ${why.join("; ")}.` : null })
    }

    const { eventId, error } = await sendAnswer(admin, s.senderAgentId!, q, r.email)
    // Not tried again by itself: the email may have gone out before the error came.
    if (error) return await save({ ...found, status: "draft", sent_event_id: eventId, note: `Not sent: ${error}` })
    await save({ ...found, status: "sent", sent_event_id: eventId, note: null })
    await restLead(admin, q.lead_id, r.waitDays)
  } catch (err) {
    await save({ status: "failed", note: `No answer written: ${failureText(err)}` })
  }
}

export function sendAnswer(
  admin: Admin,
  agentId: string,
  q: Pick<QueueRow, "lead_id" | "to_email" | "subject" | "message_id" | "email_references">,
  body: string,
) {
  return sendLeadEmail(admin, {
    leadId: q.lead_id,
    agentId,
    to: q.to_email,
    subject: followUpSubject(q.subject ?? "your brokerage"),
    body: withFooter(body),
    thread: { messageId: q.message_id, references: q.email_references },
    tracked: false,
  })
}

/** Starts no new email after `stopAt`, so the function never runs into its time limit. */
export async function runReplies(stopAt = Date.now() + 20_000, now = new Date()): Promise<{ handled: number }> {
  const s = await loadSettings()
  const mode = s.replies.mode
  if (!s.enabled || mode === "off" || !s.replies.since || !s.senderAgentId) return { handled: 0 }

  const admin = createAdminClient()
  const { data, error } = await (admin as any).rpc("email_sales_queue", {
    p_campaign: s.campaignId,
    p_agent: s.senderAgentId,
    p_since: s.replies.since,
    p_nudge_gaps: NUDGE_GAPS.slice(0, NUDGES),
  })
  if (error) throw new Error(error.message)
  const todo = ((data ?? []) as QueueRow[]).filter((q) => goodTime(q.kind, mode, q.state, now))
  if (todo.length === 0) return { handled: 0 }

  const { data: agentRow } = await (admin.from("agents") as any).select("name").eq("id", s.senderAgentId).single()
  const agent = ((agentRow as { name: string } | null)?.name ?? "our team").split(" ")[0]
  let handled = 0
  for (const q of todo) {
    if (Date.now() >= stopAt) break
    const id = await claim(admin, q)
    if (!id) continue
    await handle(admin, s, agent, q, id)
    handled++
  }
  return { handled }
}
