"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { findItem } from "@/lib/practice/units"
import { passed, plausibleReading, scoreTranscript } from "@/lib/practice/match"
import { rateMic, type MicLevels } from "@/lib/mic/check"

export interface PracticeInput {
  itemId: string
  /** What speech-to-text heard (all final words). */
  transcript: string
  durationSec: number
  wpm: number | null
  longPauses: number
  /** Levels measured while the agent read (same as the mic check). */
  mic: MicLevels | null
}

export interface PracticeResult {
  error: string | null
  accuracy?: number
  passed?: boolean
  wordsTotal?: number
  wordsRead?: number
  micRating?: "good" | "okay" | "poor" | null
  micMessage?: string | null
}

/**
 * Saves one practice reading. The score is worked out HERE from the transcript, so the browser
 * can't just claim a pass. A reading faster than people can speak is rejected.
 */
export async function recordPractice(input: PracticeInput): Promise<PracticeResult> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: "Not signed in" }
  const { data: agent } = await (supabase.from("agents") as any).select("id, name").eq("user_id", user.id).maybeSingle()
  if (!agent) return { error: "Practice is for agents" }

  const found = findItem(String(input.itemId ?? ""), agent.name as string | null)
  if (!found) return { error: "Unknown script part" }
  const transcript = String(input.transcript ?? "").slice(0, 8000)
  const durationSec = Number(input.durationSec)
  if (!transcript.trim()) return { error: "We did not hear anything. Check your microphone and try again." }

  const sum = scoreTranscript(found.item.lines, transcript)
  if (!plausibleReading(sum.read, durationSec)) return { error: "That reading was too fast to be real speech. Read it out loud at a normal speed." }

  const accuracy = Math.round(sum.accuracy * 10000) / 10000
  const ok = passed(accuracy)

  let micRating: "good" | "okay" | "poor" | null = null
  let micMessage: string | null = null
  let micDb: number | null = null
  const m = input.mic
  if (m && [m.speechDb, m.noiseDb, m.clippedFraction].every((n) => typeof n === "number" && Number.isFinite(n))) {
    const r = rateMic(m)
    micRating = r.rating
    micMessage = r.message
    micDb = Math.round(m.speechDb * 10) / 10
  }

  const wpm = typeof input.wpm === "number" && Number.isFinite(input.wpm) && input.wpm > 0 && input.wpm <= 400 ? Math.round(input.wpm * 10) / 10 : null
  const admin = createAdminClient()
  const { error } = await (admin.from("practice_attempts") as any).insert({
    agent_id: agent.id,
    section_id: found.section.id,
    item_id: found.item.id,
    accuracy,
    words_total: sum.total,
    words_matched: sum.read,
    wpm,
    long_pauses: Math.max(0, Math.min(500, Math.floor(Number(input.longPauses) || 0))),
    duration_sec: Math.round(durationSec * 10) / 10,
    mic_db: micDb,
    mic_rating: micRating,
    passed: ok,
    transcript,
  })
  if (error) return { error: /practice_attempts/.test(error.message) ? "Practice is not set up in the database yet." : error.message }

  if (micRating) {
    await (admin.from("agents") as any).update({ mic_rating: micRating, mic_rated_at: new Date().toISOString() }).eq("id", agent.id)
  }
  revalidatePath("/practice")
  revalidatePath("/agents")
  return { error: null, accuracy, passed: ok, wordsTotal: sum.total, wordsRead: sum.read, micRating, micMessage }
}
