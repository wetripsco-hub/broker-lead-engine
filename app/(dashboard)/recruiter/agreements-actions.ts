"use server"

import { randomUUID } from "node:crypto"
import { revalidatePath } from "next/cache"
import { createAdminClient } from "@/lib/supabase/admin"
import { requireAgreementAdmin } from "@/lib/agreement/admin"
import { recruitSmtpConfigured, sendRecruitEmail, newMessageId } from "@/lib/recruiter/mail"
import { textToHtml } from "@/lib/recruiter/template"
import {
  CREDENTIALS_TEMPLATE_NAME,
  DEFAULT_CREDENTIALS_BODY,
  DEFAULT_CREDENTIALS_SUBJECT,
  loginIdFor,
  pickRandom,
  renderCredentialsEmail,
  validateLeadCount,
  validatePassword,
} from "@/lib/agent-onboarding"
import { inviteLink, INVITE_SUBJECT, withInviteLink } from "@/lib/agreement/recruit"
import { sendRecruitReply } from "./actions"

const UUID = /^[0-9a-f-]{36}$/i

/** The admin opened the Agreements tab: clear the "new" badge. */
export async function markAgreementsSeen(): Promise<{ error: string | null }> {
  const me = await requireAgreementAdmin()
  if (!me) return { error: "Admin access required" }
  const { error } = await (createAdminClient().from("agreement_admin_seen") as any).upsert(
    { admin_user_id: me.id, last_seen_at: new Date().toISOString() },
    { onConflict: "admin_user_id" },
  )
  if (error) return { error: error.message }
  revalidatePath("/", "layout")
  return { error: null }
}

/** Marks a signature as rejected (no account will be made). Only a still-open signature can be rejected. */
export async function rejectAgreement(id: string, note: string): Promise<{ error: string | null }> {
  const me = await requireAgreementAdmin()
  if (!me) return { error: "Admin access required" }
  if (!UUID.test(id)) return { error: "Unknown signature" }
  const cleanNote = note.trim().slice(0, 1000) || null
  const { data, error } = await (createAdminClient().from("agent_agreements") as any)
    .update({ status: "rejected", admin_note: cleanNote })
    .eq("id", id)
    .eq("status", "signed")
    .select("id")
  if (error) return { error: error.message }
  if (!data || data.length === 0) return { error: "This signature was already handled." }
  revalidatePath("/recruiter")
  return { error: null }
}

// ── Send the agreement from a recruit's email thread ─────────────────────────

/** Emails the recruit their personal signing link, in the same thread, and records that it was sent. */
export async function sendAgreementInvite(recruitId: string, body: string): Promise<{ error: string | null }> {
  if (!(await requireAgreementAdmin())) return { error: "Admin access required" }
  if (!UUID.test(recruitId)) return { error: "Unknown recruit" }
  if (!body.trim()) return { error: "Write a message first" }
  const admin = createAdminClient()
  const { data: recruit, error } = await (admin.from("recruits") as any).select("id, agreement_token").eq("id", recruitId).maybeSingle()
  if (error) return { error: error.message }
  if (!recruit) return { error: "Recruit not found" }
  // The link stays the same on every resend, so an older email keeps working.
  let token = (recruit as { agreement_token: string | null }).agreement_token
  if (!token) {
    token = randomUUID()
    const { error: saveError } = await (admin.from("recruits") as any).update({ agreement_token: token }).eq("id", recruitId)
    if (saveError) return { error: saveError.message }
  }
  const { count } = await (admin.from("recruit_messages") as any).select("id", { count: "exact", head: true }).eq("recruit_id", recruitId)
  const sent = await sendRecruitReply(recruitId, count ? "" : INVITE_SUBJECT, withInviteLink(body, inviteLink(token)))
  if (sent.error) return sent
  const { error: markError } = await (admin.from("recruits") as any)
    .update({ agreement_sent_at: new Date().toISOString(), agreement_declined_at: null, agreement_decline_reason: null })
    .eq("id", recruitId)
  revalidatePath("/recruiter")
  return { error: markError ? `The email went out, but it could not be marked as sent: ${markError.message}` : null }
}

// ── Create the agent account, assign starting leads and email the login ──────

export interface OnboardResult {
  error?: string
  loginId?: string
  password?: string
  leadsAssigned?: number
  emailed?: boolean
  emailError?: string
}

/**
 * From a signed agreement: makes the agent's login (<part before @ of their email>@loadlinkers.co),
 * gives them N random unassigned leads and emails the credentials to the address they signed with.
 * Admin only. The account is created even if the email fails, so the admin can send the details by hand.
 */
export async function onboardAgentFromAgreement(id: string, leadCountRaw: number, passwordRaw: string): Promise<OnboardResult> {
  const me = await requireAgreementAdmin()
  if (!me) return { error: "Admin access required" }
  if (!UUID.test(id)) return { error: "Unknown signature" }
  const leadCount = validateLeadCount(leadCountRaw)
  if (!leadCount.ok) return { error: leadCount.error }
  const pw = validatePassword(passwordRaw)
  if (!pw.ok) return { error: pw.error }
  if (!recruitSmtpConfigured()) return { error: "Email sending is not set up (RECRUIT_SMTP_* in Vercel). Use Create agent account instead." }

  const admin = createAdminClient()
  const { data: row } = await (admin.from("agent_agreements") as any).select("*").eq("id", id).maybeSingle()
  const sig = row as { id: string; full_name: string; email: string; country: string; status: string; recruit_id?: string | null } | null
  if (!sig) return { error: "Signature not found" }
  if (sig.status !== "signed") return { error: "This signature was already handled." }

  // 1. The login. Try the plain name first, then name2, name3 ... if that login is taken.
  let loginId = ""
  let userId = ""
  for (let n = 0; n < 20; n++) {
    const candidate = loginIdFor(sig.email, n)
    const { data: created, error } = await admin.auth.admin.createUser({
      email: candidate,
      password: pw.value,
      email_confirm: true,
      app_metadata: { role: "agent" },
    })
    if (!error && created.user) {
      loginId = candidate
      userId = created.user.id
      break
    }
    if (error && !/already|registered|exists/i.test(error.message)) return { error: error.message }
  }
  if (!userId) return { error: "Could not find a free login ID for this person." }

  const { data: agentRow, error: agentError } = await (admin.from("agents") as any)
    .upsert({ user_id: userId, name: sig.full_name, email: loginId, active: true }, { onConflict: "user_id" })
    .select("id")
    .single()
  if (agentError || !agentRow) {
    await admin.auth.admin.deleteUser(userId) // no login without an agent row behind it
    return { error: agentError?.message ?? "Could not create the agent row" }
  }
  const agentId = (agentRow as { id: string }).id

  // 2. Starting leads: random, unassigned, new, not do-not-call.
  let leadsAssigned = 0
  if (leadCount.value > 0) {
    const pool: string[] = []
    for (let from = 0; from < 5000; from += 1000) {
      const { data } = await (admin.from("leads") as any)
        .select("id")
        .is("assigned_agent_id", null)
        .eq("stage", "new")
        .eq("do_not_call", false)
        .range(from, from + 999)
      pool.push(...((data ?? []) as Array<{ id: string }>).map((l) => l.id))
      if (!data || data.length < 1000) break
    }
    const chosen = pickRandom(pool, leadCount.value)
    for (let i = 0; i < chosen.length; i += 100) {
      const chunk = chosen.slice(i, i + 100)
      const { data, error } = await (admin.from("leads") as any)
        .update({ assigned_agent_id: agentId })
        .in("id", chunk)
        .is("assigned_agent_id", null)
        .select("id")
      if (error) break
      leadsAssigned += (data ?? []).length
    }
  }

  // 3. The email: a template named "credentials" (Recruiter > Templates) if there is one, else the built-in wording.
  const { data: tpl } = await (admin.from("recruit_templates") as any)
    .select("subject, body")
    .ilike("name", CREDENTIALS_TEMPLATE_NAME)
    .limit(1)
    .maybeSingle()
  const vars = { name: sig.full_name, loginId, password: pw.value, leads: leadsAssigned, country: sig.country }
  const subject = renderCredentialsEmail((tpl as { subject: string } | null)?.subject || DEFAULT_CREDENTIALS_SUBJECT, vars)
  const text = renderCredentialsEmail((tpl as { body: string } | null)?.body || DEFAULT_CREDENTIALS_BODY, vars)
  let emailed = false
  let emailError: string | undefined
  const messageId = newMessageId()
  try {
    await sendRecruitEmail({ to: sig.email, subject, text, html: textToHtml(text), messageId })
    emailed = true
  } catch (err) {
    emailError = err instanceof Error ? err.message : String(err)
  }

  // 4. Record it on the signature.
  const note = `${emailed ? "Login emailed" : "Login created, email FAILED"} ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC as ${loginId}, ${leadsAssigned} leads assigned.`
  await (admin.from("agent_agreements") as any)
    .update({ status: "account_created", agent_user_id: userId, admin_note: note })
    .eq("id", id)
    .eq("status", "signed")

  // 5. Their recruit record, if any: mark hired and show the login email in the thread (password hidden).
  const recruitQuery = (admin.from("recruits") as any).select("id")
  const { data: rec } = await (sig.recruit_id ? recruitQuery.eq("id", sig.recruit_id) : recruitQuery.eq("email", sig.email.toLowerCase())).maybeSingle()
  const recruitId = (rec as { id: string } | null)?.id
  if (recruitId) {
    await (admin.from("recruits") as any).update({ agent_id: agentId, stage: "hired" }).eq("id", recruitId)
    if (emailed) {
      const hidden = text.split(pw.value).join("••••••••")
      await (admin.from("recruit_messages") as any).insert({
        recruit_id: recruitId,
        direction: "outbound",
        subject,
        body_text: hidden,
        body_html: textToHtml(hidden),
        message_id: messageId,
        sent_at: new Date().toISOString(),
      })
    }
  }

  revalidatePath("/recruiter")
  revalidatePath("/agents")
  return { loginId, password: pw.value, leadsAssigned, emailed, emailError }
}
