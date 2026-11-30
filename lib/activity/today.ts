// "What did each agent do today": day boundary and per-agent tally. Pure.

export const ACTIVITY_TZ = "Asia/Karachi"

/** ISO instant of the most recent midnight in the given IANA zone. */
export function startOfDayIso(now: Date, tz: string = ACTIVITY_TZ): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false,
  }).formatToParts(now)
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0)
  // Seconds elapsed since local midnight (hour "24" can appear at midnight in some engines).
  const sinceMidnight = (g("hour") % 24) * 3600 + g("minute") * 60 + g("second")
  return new Date(Math.floor(now.getTime() / 1000) * 1000 - sinceMidnight * 1000).toISOString()
}

export interface TodayEvent {
  agentId: string | null
  channel: string
  direction: string | null
  status: string
}

export interface AgentToday {
  agentId: string
  name: string
  calls: number
  answered: number
  sms: number
  emails: number
  total: number
}

/** Counts outbound work per agent. Failed sends are not counted; calls count whenever dialled. */
export function tallyToday(agents: Array<{ id: string; name: string }>, events: TodayEvent[]): AgentToday[] {
  const rows = new Map<string, AgentToday>(
    agents.map((a) => [a.id, { agentId: a.id, name: a.name, calls: 0, answered: 0, sms: 0, emails: 0, total: 0 }]),
  )
  for (const e of events) {
    if (!e.agentId) continue
    const r = rows.get(e.agentId)
    if (!r) continue
    if (e.direction === "inbound") continue
    if (e.channel === "call") {
      r.calls++
      if (e.status === "answered") r.answered++
    } else if (e.channel === "sms" && e.status !== "failed") r.sms++
    else if (e.channel === "email" && e.status !== "failed") r.emails++
  }
  return [...rows.values()]
    .map((r) => ({ ...r, total: r.calls + r.sms + r.emails }))
    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name))
}
