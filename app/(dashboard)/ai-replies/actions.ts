"use server"

import { revalidatePath } from "next/cache"
import { headers } from "next/headers"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { loadSettings, type Admin } from "@/lib/auto-email"
import { conversation, restLead, sendAnswer, stopEmails } from "@/lib/auto-email/replies"
import { parseReply, replyRequest } from "@/lib/auto-email/reply-writer"
import { claudeAuditModel, claudeJson } from "@/lib/copilot/claude-local"
import { failureText, generateJson } from "@/lib/copilot/llm"
import { isLocalApp } from "@/lib/copilot/local-app"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"

type Result = { error?: string }

interface Row {
  id: string
  lead_id: string
  kind: "reply" | "nudge"
  status: string
  wait_days: number | null
  updated_at: string
  leads: { brokers: { company_name: string; contact_name: string | null; state: string | null } | null } | null
  source: { subject: string | null; message_id: string | null; email_references: string | null; from_email: string | null; to_email: string | null } | null
}

const SELECT = `
  id, lead_id, kind, status, wait_days, updated_at,
  leads ( brokers ( company_name, contact_name, state ) ),
  source:outreach_events!email_ai_replies_source_event_id_fkey ( subject, message_id, email_references, from_email, to_email )
`

/** The admin's own request about one waiting email. Everything about who gets it comes from the database. */
async function waitingRow(id: string): Promise<{ admin: Admin; row: Row; to: string } | { error: string }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const admin = createAdminClient()
  if (!user || !(await isAdminInDb(admin, user.id))) return { error: "Admin access required" }
  const { data } = await (admin.from("email_ai_replies") as any).select(SELECT).eq("id", id).in("status", ["draft", "failed"]).maybeSingle()
  const row = data as Row | null
  const to = row?.kind === "reply" ? row.source?.from_email : row?.source?.to_email
  if (!row?.source || !to) return { error: "This email is no longer waiting. Reload the page." }
  return { admin, row, to }
}

/** Moves the row on, unless something else did it first (a second click, or a new email from the broker). */
async function move(admin: Admin, row: Row, fields: Record<string, unknown>): Promise<boolean> {
  const { data } = await (admin.from("email_ai_replies") as any)
    .update({ ...fields, updated_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("updated_at", row.updated_at)
    .select("id")
  return Boolean(data?.length)
}

export async function sendDraft(id: string, text: string): Promise<Result> {
  const body = text.trim()
  if (!body) return { error: "The email is empty" }
  const found = await waitingRow(id)
  if ("error" in found) return found
  const { admin, row, to } = found
  const { senderAgentId } = await loadSettings()
  if (!senderAgentId) return { error: "Choose a sender in Settings > Auto email" }
  // Marked first, so a second click cannot send it twice.
  if (!(await move(admin, row, { status: "sent", draft: body, note: null }))) return { error: "This email has changed. Reload the page." }

  const { eventId, error } = await sendAnswer(
    admin,
    senderAgentId,
    { lead_id: row.lead_id, to_email: to, subject: row.source!.subject, message_id: row.source!.message_id, email_references: row.source!.email_references },
    body,
  )
  await (admin.from("email_ai_replies") as any)
    .update({ sent_event_id: eventId, ...(error ? { status: "draft", note: `Not sent: ${error}` } : {}) })
    .eq("id", id)
  if (!error) await restLead(admin, row.lead_id, row.wait_days)
  revalidatePath("/ai-replies")
  return error ? { error: `Not sent: ${error}` } : {}
}

export async function skipDraft(id: string): Promise<Result> {
  const found = await waitingRow(id)
  if ("error" in found) return found
  if (!(await move(found.admin, found.row, { status: "skipped", note: "You skipped it." }))) return { error: "This email has changed. Reload the page." }
  revalidatePath("/ai-replies")
  return {}
}

export async function rewriteDraft(id: string, wish: string): Promise<Result & { draft?: string }> {
  const found = await waitingRow(id)
  if ("error" in found) return found
  const { admin, row } = found
  const { senderAgentId } = await loadSettings()
  const { data: agent } = await (admin.from("agents") as any).select("name").eq("id", senderAgentId).maybeSingle()
  const broker = row.leads?.brokers
  try {
    const request = replyRequest({
      kind: row.kind,
      nudge: 1,
      company: broker?.company_name ?? "",
      contact: broker?.contact_name ?? null,
      state: broker?.state ?? null,
      agent: ((agent as { name: string } | null)?.name ?? "our team").split(" ")[0],
      emails: await conversation(admin, row.lead_id),
      today: new Date().toISOString().slice(0, 10),
      wish,
    })
    const gemini = async () => parseReply(await generateJson<unknown>(request))
    // waitingRow() has checked that this is the admin. On their own computer Claude writes it.
    const r = isLocalApp(await headers())
      ? (await claudeJson({ system: request.system, user: request.user, model: claudeAuditModel(), effort: "medium", kind: "task", timeoutMs: 45_000 }, parseReply, gemini)).value
      : await gemini()
    if (!r.email) return { error: "The AI thinks they want no answer. Write it yourself, or stop the emails to them." }
    if (!(await move(admin, row, { status: "draft", label: r.label, summary: r.summary, draft: r.email, wait_days: r.waitDays, note: null })))
      return { error: "This email has changed. Reload the page." }
    revalidatePath("/ai-replies")
    return { draft: r.email }
  } catch (err) {
    return { error: `Not written: ${failureText(err)}` }
  }
}

export async function stopBroker(id: string): Promise<Result> {
  const found = await waitingRow(id)
  if ("error" in found) return found
  await stopEmails(found.admin, found.to, found.row.lead_id, "You stopped it.")
  await move(found.admin, found.row, { status: "skipped", label: "stop", note: "You stopped the emails to them." })
  revalidatePath("/ai-replies")
  return {}
}

/** For a "no" that was read wrong. */
export async function allowAgain(email: string): Promise<Result> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const admin = createAdminClient()
  if (!user || !(await isAdminInDb(admin, user.id))) return { error: "Admin access required" }
  const { error } = await (admin.from("email_opt_outs") as any).delete().eq("email", email.trim().toLowerCase())
  if (error) return { error: error.message }
  revalidatePath("/ai-replies")
  return {}
}
