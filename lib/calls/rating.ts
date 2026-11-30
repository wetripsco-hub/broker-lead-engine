// Admin star ratings of calls: validation and the per-agent score board. Pure.

export interface AgentScore {
  agentId: string
  name: string
  /** Calls this agent made (all time, from the call log). */
  calls: number
  /** Calls the admin has rated. */
  rated: number
  /** Average stars (1 decimal) or null if nothing rated yet. */
  average: number | null
  /** 1..5 star counts, index 0 = 1 star. */
  spread: [number, number, number, number, number]
  label: "Good" | "Average" | "Weak" | "Not rated"
}

export function validateRating(r: unknown): { ok: true; value: number | null } | { ok: false; error: string } {
  if (r === null) return { ok: true, value: null } // clears the rating
  if (typeof r !== "number" || !Number.isInteger(r) || r < 1 || r > 5) return { ok: false, error: "Rating must be 1 to 5 stars." }
  return { ok: true, value: r }
}

export function labelFor(average: number | null, rated: number): AgentScore["label"] {
  if (average === null || rated === 0) return "Not rated"
  if (average >= 4) return "Good"
  if (average >= 3) return "Average"
  return "Weak"
}

/** Best average first; agents with no ratings go last, busiest first. */
export function buildScores(
  agents: Array<{ id: string; name: string }>,
  callCounts: Record<string, number>,
  ratings: Array<{ agentId: string; rating: number }>,
): AgentScore[] {
  const byAgent = new Map<string, number[]>()
  for (const r of ratings) byAgent.set(r.agentId, [...(byAgent.get(r.agentId) ?? []), r.rating])
  return agents
    .map((a) => {
      const rs = byAgent.get(a.id) ?? []
      const spread: AgentScore["spread"] = [0, 0, 0, 0, 0]
      for (const r of rs) spread[r - 1]++
      const average = rs.length ? Math.round((rs.reduce((s, x) => s + x, 0) / rs.length) * 10) / 10 : null
      return { agentId: a.id, name: a.name, calls: callCounts[a.id] ?? 0, rated: rs.length, average, spread, label: labelFor(average, rs.length) }
    })
    .filter((s) => s.calls > 0 || s.rated > 0)
    .sort((a, b) => (b.average ?? -1) - (a.average ?? -1) || b.rated - a.rated || b.calls - a.calls)
}
