// Which call outcome is chosen when a call ends, and what the AI may choose.
import { DISPOSITION_MENU, type DispositionKey } from "@/lib/call-dispositions"

/** Outcomes with no side effects. The rest record SMS permission, block the number or book a demo: only a person picks those. */
const AI_MAY_SELECT: DispositionKey[] = ["no_answer", "left_voicemail", "callback", "not_interested", "email_requested", "wrong_number"]

const HINT: Partial<Record<DispositionKey, string>> = {
  demo_booked: "This sounds like a booked demo.",
  trial_link_sent: "This sounds like they agreed to get the trial link by text.",
  marketplace_link_sent: "This sounds like they agreed to get the marketplace link by text.",
  do_not_call: "This sounds like they asked not to be called again.",
}

/** "" = nothing chosen yet, so the call can't be saved. Agents keep the old start. */
export function startingOutcome(answered: boolean, isAdmin: boolean): DispositionKey | "" {
  if (!answered) return "no_answer"
  return isAdmin ? "" : "not_interested"
}

/** An outcome key from the AI, or null when it is not one a caller can choose. */
export const menuOutcome = (v: unknown): DispositionKey | null => DISPOSITION_MENU.find((d) => d === v) ?? null

export function outcomeFromAi(v: unknown): { select: DispositionKey | ""; hint: string | null } {
  const key = menuOutcome(v)
  if (!key) return { select: "", hint: null }
  return AI_MAY_SELECT.includes(key) ? { select: key, hint: null } : { select: "", hint: HINT[key] ?? null }
}
