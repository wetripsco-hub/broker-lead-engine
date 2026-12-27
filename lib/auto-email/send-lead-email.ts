// One automatic email to a lead: checks the opt-out list, stores the event, sends it.
// Server only. The event is stored first, so a send that breaks halfway is never repeated.
import type { createAdminClient } from "@/lib/supabase/admin"
import { generateMessageId, replyToAddress } from "@/lib/email/message-id"
import { conversationProvider, fromAddress, sendEmail } from "@/lib/email/send"
import { buildTrackedEmailHtml } from "@/lib/email/tracking"

export interface LeadEmail {
  leadId: string
  agentId: string
  to: string
  subject: string
  body: string
  /** The email this one answers or follows up on. */
  thread?: { messageId: string | null; references: string | null }
  /** Count opens and clicks. Answers in a conversation go out as plain text, like the ones typed by hand. */
  tracked: boolean
}

export async function sendLeadEmail(
  admin: ReturnType<typeof createAdminClient>,
  m: LeadEmail,
): Promise<{ eventId: string | null; error: string | null }> {
  const to = m.to.trim().toLowerCase()
  const { data: stopped, error: listError } = await (admin.from("email_opt_outs") as any).select("email").eq("email", to).maybeSingle()
  if (listError) return { eventId: null, error: "the opt-out list could not be checked" }
  if (stopped) return { eventId: null, error: "this address asked for no more email" }

  const provider = m.thread ? conversationProvider() : undefined
  const from = fromAddress(provider)
  const messageId = generateMessageId(from)
  const inReplyTo = m.thread?.messageId ?? undefined
  const references = [m.thread?.references, m.thread?.messageId].filter(Boolean).join(" ") || undefined

  const { data: ev, error: insertError } = await (admin.from("outreach_events") as any)
    .insert({
      lead_id: m.leadId,
      agent_id: m.agentId,
      channel: "email",
      direction: "outbound",
      status: "pending",
      subject: m.subject,
      message_body: m.body,
      from_email: from,
      to_email: to,
      message_id: messageId,
      in_reply_to: inReplyTo ?? null,
      email_references: references ?? null,
    })
    .select("id")
    .single()
  if (insertError || !ev) return { eventId: null, error: insertError?.message ?? "the email could not be stored" }

  const eventId = (ev as { id: string }).id
  const { id: externalId, error } = await sendEmail({
    to,
    subject: m.subject,
    text: m.body,
    html: m.tracked ? buildTrackedEmailHtml(m.body, eventId) : undefined,
    messageId,
    replyTo: replyToAddress(),
    inReplyTo,
    references,
    provider,
  })
  await (admin.from("outreach_events") as any)
    .update({ status: error ? "failed" : "sent", external_id: externalId, send_error: error })
    .eq("id", eventId)
  return { eventId, error }
}
