// Admin notices to agents: what shows on the agent's screen and when calls are switched off. Pure, no DB.
//
// - Display: "ticker" = scrolling banner on every page; "popup" = must click "I have read this";
//   "both" = the popup until it is read, and the ticker keeps running as well.
// - Call stop (outbound calls only) lasts until a time, or until training is finished
//   (script sections passed + optionally a fresh mic check), or until the admin lifts it.

export type NoticeDisplay = "ticker" | "popup" | "both"

export interface NoticeRow {
  id: string
  agent_id: string
  title: string
  message: string
  display: NoticeDisplay | string
  block_calls: boolean
  block_until: string | null
  block_until_training: boolean
  required_sections: string[] | null
  require_mic: boolean
  created_at: string
  acknowledged_at: string | null
  ended_at: string | null
  block_lifted_at: string | null
}

export const BLOCK_CHOICES = [
  { id: "none", label: "Don't stop calls", hours: 0 },
  { id: "1d", label: "Stop calls for 1 day", hours: 24 },
  { id: "2d", label: "Stop calls for 2 days", hours: 48 },
  { id: "7d", label: "Stop calls for 7 days", hours: 168 },
  { id: "training", label: "Stop calls until training is done", hours: 0 },
] as const
export type BlockChoice = (typeof BLOCK_CHOICES)[number]["id"]

export const TITLE_MAX = 80
export const MESSAGE_MAX = 1000

export interface NoticeInput {
  title: string
  message: string
  display: string
  block: string
  /** Script section ids (training block). */
  sections: string[]
  requireMic: boolean
}

export interface NoticeInsert {
  title: string
  message: string
  display: NoticeDisplay
  block_calls: boolean
  block_until: string | null
  block_until_training: boolean
  required_sections: string[]
  require_mic: boolean
}

/** Checks the admin's form. `validSections` = the section ids that can be practised. */
export function validateNotice(
  input: NoticeInput,
  validSections: string[],
  now: Date = new Date(),
): { ok: true; row: NoticeInsert } | { ok: false; error: string } {
  const title = (input.title ?? "").trim() || "Notice from admin"
  const message = (input.message ?? "").trim()
  if (!message) return { ok: false, error: "Write the message first" }
  if (title.length > TITLE_MAX) return { ok: false, error: `Title is too long (max ${TITLE_MAX} characters)` }
  if (message.length > MESSAGE_MAX) return { ok: false, error: `Message is too long (max ${MESSAGE_MAX} characters)` }
  if (input.display !== "ticker" && input.display !== "popup" && input.display !== "both") return { ok: false, error: "Choose popup, ticker or both" }

  const choice = BLOCK_CHOICES.find((c) => c.id === input.block)
  if (!choice) return { ok: false, error: "Unknown call-stop choice" }

  const sections = [...new Set((input.sections ?? []).filter((s) => validSections.includes(s)))]
  if (choice.id === "training") {
    if (sections.length === 0 && !input.requireMic) return { ok: false, error: "Pick at least one script part or the mic check for the training" }
    return {
      ok: true,
      row: { title, message, display: input.display, block_calls: true, block_until: null, block_until_training: true, required_sections: sections, require_mic: !!input.requireMic },
    }
  }
  const timed = choice.hours > 0
  return {
    ok: true,
    row: {
      title,
      message,
      display: input.display,
      block_calls: timed,
      block_until: timed ? new Date(now.getTime() + choice.hours * 3_600_000).toISOString() : null,
      block_until_training: false,
      required_sections: [],
      require_mic: false,
    },
  }
}

// ── Call stop ────────────────────────────────────────────────────────────────

export interface BlockContext {
  now: Date
  /** Practice attempts that passed: item id + when. Only those after the notice was created count. */
  passedAttempts: Array<{ item_id: string; created_at: string }>
  /** section id → ids of the spoken items in it. */
  sectionItems: Record<string, string[]>
  /** When the agent last passed the mic check (null = never). */
  micCheckedAt: string | null
}

export interface BlockStatus {
  blocked: boolean
  /** For a timed stop: when calls come back. */
  until: string | null
  /** For a training stop: what is left. */
  remaining: { items: number; mic: boolean } | null
  message: string | null
}

const NOT_BLOCKED: BlockStatus = { blocked: false, until: null, remaining: null, message: null }

/** What is still missing for a training stop (items to pass, mic check). Items/mic both 0/false = done. */
export function trainingRemaining(n: NoticeRow, ctx: BlockContext): { items: number; mic: boolean } {
  const since = new Date(n.created_at).getTime()
  const passed = new Set(ctx.passedAttempts.filter((a) => new Date(a.created_at).getTime() >= since).map((a) => a.item_id))
  let items = 0
  for (const s of n.required_sections ?? []) for (const id of ctx.sectionItems[s] ?? []) if (!passed.has(id)) items++
  const mic = n.require_mic && !(ctx.micCheckedAt && new Date(ctx.micCheckedAt).getTime() >= since)
  return { items, mic }
}

export function noticeBlock(n: NoticeRow, ctx: BlockContext, fmtTime: (iso: string) => string = (s) => s): BlockStatus {
  if (!n.block_calls || n.ended_at || n.block_lifted_at) return NOT_BLOCKED

  if (n.block_until) {
    if (ctx.now.getTime() >= new Date(n.block_until).getTime()) return NOT_BLOCKED
    return {
      blocked: true,
      until: n.block_until,
      remaining: null,
      message: `Your calling is switched off by the admin until ${fmtTime(n.block_until)}. Read your notice.`,
    }
  }

  if (n.block_until_training) {
    const r = trainingRemaining(n, ctx)
    const hasRequirement = (n.required_sections?.length ?? 0) > 0 || n.require_mic
    // Nothing to finish (should not happen: the form requires something) → only the admin can lift it.
    if (hasRequirement && r.items === 0 && !r.mic) return NOT_BLOCKED
    const parts: string[] = []
    if (r.items > 0) parts.push(`pass ${r.items} more script part${r.items === 1 ? "" : "s"} on Script practice`)
    if (r.mic) parts.push("pass the Mic check")
    return {
      blocked: true,
      until: null,
      remaining: r,
      message: parts.length
        ? `Your calling is switched off until you finish your training: ${parts.join(" and ")}.`
        : "Your calling is switched off by the admin.",
    }
  }
  return { blocked: true, until: null, remaining: null, message: "Your calling is switched off by the admin." }
}

/** The first message that blocks this agent's calls, or null. */
export function firstBlock(
  rows: NoticeRow[],
  ctx: BlockContext,
  fmtTime?: (iso: string) => string,
): { notice: NoticeRow; status: BlockStatus } | null {
  for (const n of rows) {
    const s = noticeBlock(n, ctx, fmtTime)
    if (s.blocked) return { notice: n, status: s }
  }
  return null
}

// ── What the agent sees ──────────────────────────────────────────────────────

export interface TickerItem {
  id: string
  text: string
  tone: "info" | "block"
}

export interface AgentBanner {
  /** Popups still to be read (oldest first). */
  popups: Array<{ id: string; title: string; message: string; blockLine: string | null }>
  ticker: TickerItem[]
}

/** Notices → what shows on the agent's screen. Newest first in = newest first out for the ticker. */
export function buildAgentBanner(
  rows: NoticeRow[],
  ctx: BlockContext,
  fmtTime?: (iso: string) => string,
): AgentBanner {
  const live = rows.filter((n) => !n.ended_at)
  const popups: AgentBanner["popups"] = []
  const ticker: TickerItem[] = []
  for (const n of [...live].sort((a, b) => a.created_at.localeCompare(b.created_at))) {
    const block = noticeBlock(n, ctx, fmtTime)
    const blockLine = block.blocked ? block.message : null
    const wantsPopup = n.display === "popup" || n.display === "both"
    const wantsTicker = n.display === "ticker" || n.display === "both"
    if (wantsPopup && !n.acknowledged_at) popups.push({ id: n.id, title: n.title, message: n.message, blockLine })
    // A popup-only notice waits for the click; anything else with a ticker (or a call stop) runs in the ticker.
    if (wantsPopup && !n.acknowledged_at && !wantsTicker) continue
    if (block.blocked) {
      ticker.push({ id: n.id, tone: "block", text: `${n.title}: ${n.message}  —  ${block.message}` })
    } else if (wantsTicker) {
      ticker.push({ id: n.id, tone: "info", text: `${n.title}: ${n.message}` })
    }
  }
  return { popups, ticker: ticker.reverse() }
}

/** For the admin's list: one line about a notice. */
export function noticeState(n: NoticeRow, ctx: BlockContext): "ended" | "calls_off" | "active" | "read" {
  if (n.ended_at) return "ended"
  if (noticeBlock(n, ctx).blocked) return "calls_off"
  if (n.display === "popup" && n.acknowledged_at) return "read"
  return "active"
}
