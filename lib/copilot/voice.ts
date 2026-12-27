// The voice of the customer on a practice call: Deepgram reads the words aloud.
import { LlmError } from "./llm"
import { VOICE_RATE } from "./pcm"

const VOICES = ["orion", "thalia", "apollo", "andromeda", "arcas"]

/** 16-bit mono sound at VOICE_RATE, arriving while it is being made. */
export async function speak(text: string, voice: number): Promise<ReadableStream<Uint8Array>> {
  const key = process.env.DEEPGRAM_API_KEY
  if (!key) throw new LlmError("DEEPGRAM_API_KEY not set", 503, "not_configured")
  const model = `aura-2-${VOICES[voice % VOICES.length]}-en`
  const res = await fetch(`https://api.deepgram.com/v1/speak?model=${model}&encoding=linear16&container=none&sample_rate=${VOICE_RATE}`, {
    method: "POST",
    headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(20_000),
  })
  if (!res.ok || !res.body) throw new LlmError(`Deepgram voice failed (${res.status})`, 502, "failed")
  return res.body
}
