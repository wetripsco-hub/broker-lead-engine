// Pure helpers for the agreement step inside a recruit's email thread (shared by server and client).
import { PORTAL_URL } from "@/lib/agent-onboarding"
import type { AgreementRow } from "./format"

export const INVITE_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const DECLINE_MAX = 1000

/** Name of the template (Recruiter > Templates) that overrides the built-in invite wording. */
export const INVITE_TEMPLATE_NAME = "agreement"

export function inviteLink(token: string): string {
  return `${PORTAL_URL}/agreement?invite=${token}`
}

export const DEFAULT_INVITE_BODY = `Hi {{first_name}},

We liked your video. The next step is to read and sign our sales agent agreement:

{{agreement_link}}

It takes a few minutes. If you have a question, or you decide not to sign, you can tell us on the same page or reply to this email.

Regards,
Loadlinkers Team`

export const ASK_WHY_BODY = `Hi {{first_name}},

We have not received your signed agreement yet. Is something stopping you, or do you have a question about it? Just reply to this email and tell us.

You can sign here:
{{agreement_link}}

Regards,
Loadlinkers Team`

/** Puts the personal link in the email; adds it at the end if the text has no placeholder. */
export function withInviteLink(body: string, link: string): string {
  if (/\{\{\s*agreement_link\s*\}\}/i.test(body)) return body.replace(/\{\{\s*agreement_link\s*\}\}/gi, link)
  return `${body.trimEnd()}\n\n${link}`
}

export type RecruitAgreementState = "none" | "not_signed" | "declined" | "signed" | "account_created" | "rejected"

export interface RecruitAgreementFields {
  id: string
  email: string
  agreement_sent_at?: string | null
  agreement_declined_at?: string | null
}

const time = (iso: string | null | undefined) => (iso ? new Date(iso).getTime() : 0)

/** The signature that belongs to a recruit: sent through their invite link, or signed with their email. */
export function agreementFor(r: RecruitAgreementFields, agreements: AgreementRow[]): AgreementRow | null {
  const email = r.email.trim().toLowerCase()
  const mine = agreements
    .filter((a) => (a.recruit_id ? a.recruit_id === r.id : a.email.trim().toLowerCase() === email))
    .sort((a, b) => time(b.signed_at) - time(a.signed_at))
  return mine.find((a) => a.status === "account_created") ?? mine[0] ?? null
}

export function agreementState(r: RecruitAgreementFields, row: AgreementRow | null): RecruitAgreementState {
  // A rejected signature is replaced by a newer invite: we are waiting for them again.
  if (row && !(row.status === "rejected" && time(r.agreement_sent_at) > time(row.signed_at))) return row.status
  if (r.agreement_declined_at && time(r.agreement_declined_at) >= time(r.agreement_sent_at)) return "declined"
  return r.agreement_sent_at ? "not_signed" : "none"
}

export const AGREEMENT_STATE_LABEL: Record<RecruitAgreementState, string> = {
  none: "",
  not_signed: "Not signed",
  declined: "Declined",
  signed: "Signed",
  account_created: "ID sent",
  rejected: "Rejected",
}
