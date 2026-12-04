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

/** Used only when the thread has no earlier email; otherwise the reply keeps the thread's subject. */
export const INVITE_SUBJECT = "Interview Invitation - Position at Loadlinkers"

// The owner's wording.
export const DEFAULT_INVITE_BODY = `Hi {{first_name}},

Thank you for your introduction video. We have watched it, and we are happy to move you forward to onboarding.

Here is a summary of what you can expect:

Company background: Loadlinkers is a US-based entity, organized and operating under United States corporate and business laws. You don't need to bring any tools or equipment of your own. The leads, calling system and portal are all provided by the company.

1. Plans and what you earn: You earn 30% commission on each sale. Each plan is a separate customer sale:
* Starter: one customer at $69/month. You earn $20.70 every month.
* Growth: one customer at $189/month. You earn $56.70 every month.
* Scale: one custom-setup customer at $799/month. You earn $239.70 every month.
Each extra user a customer adds is $25/month, and you earn 30% of that too. This is recurring commission, paid as long as your customer stays subscribed.

2. Leads and calling: You don't need to find leads or use outside tools. Fresh US freight brokers are assigned to you in our agent portal. You call them directly from the portal with one click, and every call, note and lead detail is saved in one place.

3. Your schedule: There are no monthly targets and no fixed hours. You can start calling whenever our US calling window is open, and the app lets you work at your own pace within it.

4. Payouts: Commissions are paid on the 15th of each month for the previous month's sales. You enter your payment details in the agent portal.

5. Agreement: If you are interested in moving forward, please review and sign our Sales Agent Code of Conduct & Commission Agreement online here:
{{agreement_link}}

Read the full agreement, then type your full legal name, email and country at the bottom and click "Sign agreement". Please use the same email address you are using to talk with us. Once you sign, we will be notified automatically, and we will set up your agent account and send your login details and onboarding material.

To continue, please reply to confirm that you are interested in moving forward.

Best regards,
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
