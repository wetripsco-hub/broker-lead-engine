// How the admin's live transcript is put together. The agents' copilot keeps its own, older
// way in components/copilot/use-transcription.ts.
import type { Speaker, Turn } from "./types"

export interface Bubble {
  id: number
  speaker: Speaker
  /** Finalised text. */
  text: string
  /** Not-yet-final words, shown lighter. */
  interim: string
  /** True once Deepgram reported an endpoint (speech_final) for this utterance. */
  closed: boolean
}

/** One result from Deepgram. The end-of-speech signal often arrives with no text at all. */
export function addResult(prev: Bubble[], speaker: Speaker, text: string, isFinal: boolean, speechFinal: boolean): Bubble[] {
  const i = prev.findLastIndex((b) => b.speaker === speaker)
  const last = i >= 0 && !prev[i].closed ? prev[i] : null
  if (!text) {
    if (!last || !isFinal) return prev
    return prev.with(i, { ...last, interim: "", closed: speechFinal })
  }
  // The other side has answered since: this is a new turn, or the order of the talk is lost.
  const answered = !!last && !last.interim && !!last.text && prev.slice(i + 1).some((b) => b.text || b.interim)
  const base = last && !answered ? last : { id: (prev.at(-1)?.id ?? 0) + 1, speaker, text: "", interim: "", closed: false }
  const next = isFinal ? { ...base, text: `${base.text} ${text}`.trim(), interim: "", closed: speechFinal } : { ...base, interim: text }
  return base === last ? prev.with(i, next) : [...prev, next]
}

export const UNCLEAR = "(unclear)"

/**
 * Everything heard, with the words that are not final yet: the last ones of a call never become
 * final. `markGuesses` puts "(unclear)" after those, because Deepgram often gets them wrong.
 */
export function toTurns(bubbles: Bubble[], markGuesses = false): Turn[] {
  return bubbles
    .map((b) => ({ speaker: b.speaker, text: `${b.text} ${b.interim}${markGuesses && b.interim ? ` ${UNCLEAR}` : ""}`.trim() }))
    .filter((t) => t.text)
}

const key = (w: string) => w.toLowerCase().replace(/[’‘]/g, "'").replace(/[^a-z0-9$']/g, "")

/** The words alone, so a comma that comes or goes is not a change. */
export function spokenWords(text: string): string[] {
  return text.split(/\s+/).map(key).filter(Boolean)
}

/**
 * What was said since the last time we reacted to this utterance. "" when nothing is new:
 * Deepgram also rewrites a word or two of what it had already sent.
 */
export function newWords(before: string, now: string): string {
  const old = spokenWords(before)
  const tokens = now.split(/\s+/).filter((w) => key(w))
  if (old.every((w, i) => key(tokens[i] ?? "") === w)) return tokens.slice(old.length).join(" ")
  return Math.abs(tokens.length - old.length) <= 2 ? "" : now.trim()
}
