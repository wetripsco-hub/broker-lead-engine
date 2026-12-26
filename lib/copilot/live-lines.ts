// Which line is on the live screen. The rule that matters: an AI answer never replaces a
// line the caller may still be reading; it waits underneath until they click it.
import type { LiveText } from "./live-format"

export interface LiveLine extends LiveText {
  source: "instant" | "script" | "claude" | "gemini"
  label: string
  /** Roman Urdu for ready-made lines; AI lines arrive in the chosen language already. */
  meansUr?: string
  /** Seconds from the end of the broker's sentence to the full answer. Null while it streams. */
  seconds: number | null
  shownAt: number
}

export interface LiveState {
  main: LiveLine | null
  under: LiveLine | null
  previous: LiveLine | null
  /** Broker sentences so far. An answer belongs to one of them; older ones are dropped. */
  turn: number
  /** The sentence `main` was put up for. */
  mainTurn: number
  /** Where the answer to the current sentence is being written. */
  slot: "main" | "under" | null
}

export type LiveAction =
  | { type: "broker"; now: number; instant: LiveLine | null }
  | { type: "answer"; turn: number; now: number; line: LiveLine; agentSaid: string }
  | { type: "pick"; line: LiveLine }
  | { type: "bringUp"; now: number }
  | { type: "back"; now: number }

export const emptyLive: LiveState = { main: null, under: null, previous: null, turn: 0, mainTurn: 0, slot: null }

const words = (s: string) => s.toLowerCase().replace(/[’]/g, "'").match(/[a-z0-9$']+/g) ?? []

/** True when the caller's own transcript shows they have read the line out. */
export function wasRead(line: LiveLine, agentSaid: string): boolean {
  const said = new Set(words(agentSaid))
  const say = words(line.say)
  const end = say.slice(-5)
  const hits = (list: string[]) => list.filter((w) => said.has(w)).length / Math.max(1, list.length)
  return hits(say) >= 0.6 && hits(end) >= 0.6
}

/** Still being read: not heard yet, and less time has passed than reading it aloud takes. */
export function beingRead(line: LiveLine, now: number, agentSaid: string): boolean {
  if (now - line.shownAt >= 1000 + words(line.say).length * 400) return false
  return !wasRead(line, agentSaid)
}

export function liveReducer(s: LiveState, a: LiveAction): LiveState {
  switch (a.type) {
    case "broker": {
      // Drop an unfinished old answer; half a sentence is no use to anyone.
      const cut = s.slot === "main" && s.main?.seconds === null
      const main = cut ? s.previous : s.main
      const previous = cut ? null : s.previous
      const turn = s.turn + 1
      const base = { turn, slot: null, under: null }
      if (a.instant) {
        const same = a.instant.label === main?.label
        return { ...base, mainTurn: turn, main: same ? main : a.instant, previous: same ? previous : (main ?? previous) }
      }
      // The opener is on screen before anyone speaks; the reading time starts at their "hello".
      const first = s.turn === 0 && main?.source === "script"
      return { ...base, mainTurn: s.mainTurn, main: first && main ? { ...main, shownAt: a.now } : main, previous }
    }
    case "answer": {
      if (a.turn !== s.turn) return s
      if (s.slot === "main" && s.main) return { ...s, main: { ...a.line, shownAt: s.main.shownAt } }
      if (s.slot === "under") return { ...s, under: a.line }
      const keep = s.main && (s.mainTurn === s.turn || beingRead(s.main, a.now, a.agentSaid))
      if (keep) return { ...s, under: a.line, slot: "under" }
      return { ...s, previous: s.main, main: a.line, mainTurn: s.turn, slot: "main" }
    }
    case "pick":
      // An answer that was streaming into the main line carries on underneath.
      if (s.slot === "main" && s.main?.seconds === null) return { ...s, under: s.main, main: a.line, mainTurn: s.turn, slot: "under" }
      return { ...s, previous: s.main, main: a.line, mainTurn: s.turn }
    case "bringUp":
      if (!s.under) return s
      return { ...s, previous: s.main, main: { ...s.under, shownAt: a.now }, mainTurn: s.turn, under: null, slot: s.slot === "under" ? "main" : s.slot }
    case "back":
      if (!s.previous) return s
      return { ...s, main: { ...s.previous, shownAt: a.now }, mainTurn: s.turn, previous: s.main, slot: s.slot === "main" ? null : s.slot }
  }
}
