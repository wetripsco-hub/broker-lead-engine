// Campaigns: one per brand we call for (Loadlinkers and whatever is added later). A lead belongs
// to exactly one campaign; the campaign decides the calling script and the number calls and
// texts go out from. Loadlinkers is the default one and behaves as it always did.

import { toE164 } from "@/lib/phone"

/** The Loadlinkers campaign. Fixed id so the database default and the code agree. */
export const DEFAULT_CAMPAIGN_ID = "00000000-0000-4000-8000-000000000001"

export interface Campaign {
  id: string
  name: string
  /** E.164, or null = the company default number. */
  caller_number: string | null
  /** Plain-text call script, or null = the built-in Loadlinkers script. */
  script: string | null
  is_default: boolean
}

type NumberOf = Pick<Campaign, "caller_number"> | null | undefined

/** Number this campaign's calls go out from: its own, else the company default (as before). */
export function voiceNumberFor(c: NumberOf): string {
  return toE164(c?.caller_number) ?? process.env.NEXT_PUBLIC_TELNYX_FROM_NUMBER ?? ""
}

/** Number this campaign's texts go out from: its own, else the company text number (as before). */
export function smsNumberFor(c: NumberOf): string | null {
  return toE164(c?.caller_number) ?? toE164(process.env.TELNYX_SMS_NUMBER)
}

export const CAMPAIGN_NAME_MAX = 60
export const CAMPAIGN_SCRIPT_MAX = 20000
