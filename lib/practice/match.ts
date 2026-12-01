// Script practice: follows what the agent says against the script, word by word. Pure, no DOM.
//
// - The script is cut into pieces ("tokens"). Plain words are matched against the spoken words;
//   numbers and ALL-CAPS short forms (FMCSA, TMS, $799, 15-minute) are "soft": speech-to-text
//   spells them out in different ways, so they count as read when the agent gets past them.
// - Spoken words that are not the next script words are ignored (um, repeats, extra words),
//   but a word a few places ahead is accepted and the words in between count as skipped.
// - A skipped word can still be fixed by saying it again a little later.

export interface ScriptToken {
  /** What is shown (keeps punctuation; a hyphen stays on the first piece of "rate-cons"). */
  raw: string
  /** Lower-case letters/digits/apostrophes; empty for pure punctuation ("—"). */
  norm: string
  /** Pure punctuation: shown, never scored. */
  skip: boolean
  /** Numbers / acronyms: credited when the agent gets past them. */
  soft: boolean
  /** True when a space follows this piece (false inside "rate-cons"). */
  spaceAfter: boolean
}

export type WordStatus = "pending" | "read" | "skipped"

export interface MatchState {
  tokens: ScriptToken[]
  status: WordStatus[]
  /** Index of the next scorable token to read (tokens.length when finished). */
  pos: number
  /** performance.now()-style time each word was read (ms), for pace. */
  readAt: Array<number | null>
}

export const PASS_ACCURACY = 0.85
/** A good talking speed on a call (words per minute). */
export const GOOD_WPM = { min: 110, max: 175 }
/** Faster than this can't be real speech: the result is rejected. */
export const MAX_PLAUSIBLE_WPM = 250
export const LONG_PAUSE_MS = 1500

const STOP = new Set([
  "a", "an", "the", "to", "of", "and", "or", "in", "on", "at", "for", "is", "it", "i", "you", "we", "my", "your", "so", "that", "this", "with", "be", "are", "as", "if", "do", "have", "just", "can", "will", "not", "no", "yes", "but", "me", "us", "our", "from", "by",
])
const LOOK_STRICT = 6
const LOOK_STOP = 2
const LOOK_BACK = 12

export function normWord(w: string): string {
  return w
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[’‘]/g, "'")
    .replace(/[^a-z0-9']/g, "")
    .replace(/^'+|'+$/g, "")
}

/** Cuts one line of script into display/matching pieces. */
export function tokenizeLine(line: string): ScriptToken[] {
  const out: ScriptToken[] = []
  for (const chunk of line.split(/\s+/).filter(Boolean)) {
    // Keep the dash/slash on the piece before it so the text still reads "rate-cons".
    const pieces = chunk.split(/(?<=[-–—/])/).filter(Boolean)
    pieces.forEach((piece, i) => {
      const norm = normWord(piece)
      const letters = piece.replace(/[^A-Za-z]/g, "")
      const acronym = letters.length >= 2 && letters === letters.toUpperCase() && /[A-Z]/.test(letters)
      out.push({
        raw: piece,
        norm,
        skip: norm === "",
        soft: norm !== "" && (/\d/.test(norm) || acronym),
        spaceAfter: i === pieces.length - 1,
      })
    })
  }
  return out
}

export function tokenizeScript(lines: string[]): ScriptToken[][] {
  return lines.map(tokenizeLine)
}

/** All lines as one flat token list (what the matcher runs on). */
export function flatten(lines: ScriptToken[][]): ScriptToken[] {
  return lines.flat()
}

/** Spoken text → normalised words (hyphens split, empties dropped). */
export function splitSpoken(text: string): string[] {
  return text
    .split(/[\s\-–—/]+/)
    .map(normWord)
    .filter(Boolean)
}

function lev1(a: string, b: string): boolean {
  if (a === b) return true
  if (Math.abs(a.length - b.length) > 1) return false
  let i = 0
  while (i < a.length && i < b.length && a[i] === b[i]) i++
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1)
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : b.slice(i + 1) === a.slice(i)
}

export function sameWord(spoken: string, script: string): boolean {
  if (spoken === script) return true
  if (spoken.length >= 3 && (spoken + "s" === script || script + "s" === spoken)) return true
  return spoken.length >= 5 && script.length >= 5 && lev1(spoken, script)
}

function nextScorable(tokens: ScriptToken[], from: number): number {
  let i = from
  while (i < tokens.length && tokens[i].skip) i++
  return i
}

export function startState(tokens: ScriptToken[]): MatchState {
  return {
    tokens,
    status: tokens.map(() => "pending" as WordStatus),
    pos: nextScorable(tokens, 0),
    readAt: tokens.map(() => null),
  }
}

/** Feeds spoken words to the matcher. Returns a new state (the old one is untouched). */
export function advance(prev: MatchState, spoken: string[], now = 0): MatchState {
  const { tokens } = prev
  const status = [...prev.status]
  const readAt = [...prev.readAt]
  let pos = prev.pos

  for (let s = 0; s < spoken.length; s++) {
    const w = spoken[s]
    if (!w) continue
    const maxStrict = STOP.has(w) ? LOOK_STOP : LOOK_STRICT

    // Try the single word, then the word joined with the next one ("load" + "linkers").
    const candidates: Array<{ word: string; used: number }> = [{ word: w, used: 1 }]
    if (s + 1 < spoken.length && spoken[s + 1]) candidates.push({ word: w + spoken[s + 1], used: 2 })

    let hit = -1
    let used = 1
    for (const c of candidates) {
      let strictSeen = 0
      for (let j = pos; j < tokens.length && strictSeen <= maxStrict; j++) {
        const t = tokens[j]
        if (t.skip || t.soft) continue
        if (sameWord(c.word, t.norm)) {
          hit = j
          used = c.used
          break
        }
        strictSeen++
      }
      if (hit >= 0) break
    }

    if (hit >= 0) {
      for (let j = pos; j < hit; j++) {
        const t = tokens[j]
        if (t.skip) continue
        if (status[j] === "pending") status[j] = t.soft ? "read" : "skipped"
      }
      status[hit] = "read"
      readAt[hit] = now
      pos = nextScorable(tokens, hit + 1)
      s += used - 1
      continue
    }

    // Not ahead: maybe the agent is fixing a word they skipped a moment ago.
    if (!STOP.has(w)) {
      for (let j = pos - 1, back = 0; j >= 0 && back < LOOK_BACK; j--) {
        if (tokens[j].skip) continue
        back++
        if (status[j] === "skipped" && sameWord(w, tokens[j].norm)) {
          status[j] = "read"
          readAt[j] = now
          break
        }
      }
    }
  }
  return { tokens, status, pos, readAt }
}

export interface MatchSummary {
  total: number
  read: number
  skipped: number
  pending: number
  /** read / total, 0..1 */
  accuracy: number
}

export function summarize(state: MatchState): MatchSummary {
  const { tokens, status } = state
  // Trailing numbers/acronyms (nothing after them to get past) count once the word before is read.
  const st = [...status]
  for (let j = tokens.length - 1; j >= 0; j--) {
    const t = tokens[j]
    if (t.skip) continue
    if (!t.soft) break
    if (st[j] !== "pending") break
    let k = j - 1
    while (k >= 0 && (tokens[k].skip || tokens[k].soft)) k--
    if (k >= 0 && st[k] === "read") st[j] = "read"
    else break
  }
  let total = 0
  let read = 0
  let skipped = 0
  for (let j = 0; j < tokens.length; j++) {
    if (tokens[j].skip) continue
    total++
    if (st[j] === "read") read++
    else if (st[j] === "skipped") skipped++
  }
  return { total, read, skipped, pending: total - read - skipped, accuracy: total ? read / total : 0 }
}

/** Scores a whole transcript against the script (the server uses this; the browser's live view uses advance). */
export function scoreTranscript(lines: string[], transcript: string): MatchSummary {
  const state = advance(startState(flatten(tokenizeScript(lines))), splitSpoken(transcript))
  return summarize(state)
}

// ── Pace, pauses ─────────────────────────────────────────────────────────────

export function paceStats(state: MatchState): { wpm: number | null; longPauses: number } {
  const times: number[] = []
  state.tokens.forEach((t, j) => {
    const at = state.readAt[j]
    if (!t.skip && state.status[j] === "read" && at !== null) times.push(at)
  })
  if (times.length < 4) return { wpm: null, longPauses: 0 }
  times.sort((a, b) => a - b)
  const spanMs = times[times.length - 1] - times[0]
  let longPauses = 0
  for (let i = 1; i < times.length; i++) if (times[i] - times[i - 1] > LONG_PAUSE_MS) longPauses++
  return { wpm: spanMs >= 2000 ? Math.round((times.length / spanMs) * 60_000) : null, longPauses }
}

export type PaceVerdict = "slow" | "good" | "fast"

export function paceVerdict(wpm: number): PaceVerdict {
  return wpm < GOOD_WPM.min ? "slow" : wpm > GOOD_WPM.max ? "fast" : "good"
}

export const PACE_ADVICE: Record<PaceVerdict, string> = {
  slow: "A little slow. Try to keep a steady, natural pace without long gaps.",
  good: "Good speed: clear and easy to follow.",
  fast: "Too fast. Slow down a little so brokers can follow every word.",
}

/** Speech-to-text can be fooled by pasting or playing a recording: a reading faster than people speak is rejected. */
export function plausibleReading(wordsRead: number, durationSec: number): boolean {
  if (!(durationSec > 0) || durationSec > 900) return false
  return (wordsRead / durationSec) * 60 <= MAX_PLAUSIBLE_WPM
}

export function passed(accuracy: number): boolean {
  return accuracy >= PASS_ACCURACY
}
