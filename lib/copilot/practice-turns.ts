// When it is the customer's turn on a practice call, read from the live transcript.
import { spokenWords, UNCLEAR } from "./transcript"
import type { Turn } from "./types"

/** Reading aloud has pauses between sentences; a question is where the other side answers. */
const QUESTION_PAUSE_MS = 900
const PAUSE_MS = 2_200

/** "Broker: …\nAgent: …", as the live screen hands it up, back to turns. */
export function transcriptTurns(transcript: string): Turn[] {
  return transcript
    .split("\n")
    .map((l) => l.match(/^(Broker|Agent): (.*)$/))
    .filter((m) => m !== null)
    .map((m) => ({ speaker: m[1] === "Broker" ? ("broker" as const) : ("agent" as const), text: m[2].replaceAll(UNCLEAR, "").trim() }))
    .filter((t) => t.text)
}

/** Everything the caller has said on this call, as words. */
export const callerWords = (turns: Turn[]) => turns.filter((t) => t.speaker === "agent").flatMap((t) => spokenWords(t.text))

/** How long the caller has to be quiet before the customer answers. */
export const pauseFor = (turns: Turn[]) => (turns.findLast((t) => t.speaker === "agent")?.text.endsWith("?") ? QUESTION_PAUSE_MS : PAUSE_MS)
