"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { judgeMic, rateMic } from "@/lib/mic/check"

/** Saves a passing mic check for the signed-in agent. The pass/fail rule runs here, not in the browser. */
export async function recordMicCheck(levels: { speechDb: number; noiseDb: number; clippedFraction: number }): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: "Not signed in" }

  const nums = [levels?.speechDb, levels?.noiseDb, levels?.clippedFraction]
  if (nums.some((n) => typeof n !== "number" || !Number.isFinite(n))) return { error: "Invalid test result" }
  const verdict = judgeMic(levels)
  if (!verdict.pass) return { error: verdict.message }

  const { error } = await (createAdminClient().from("agents") as any)
    .update({
      mic_checked_at: new Date().toISOString(),
      mic_speech_db: Math.round(levels.speechDb * 10) / 10,
      mic_noise_db: Math.round(levels.noiseDb * 10) / 10,
      mic_rating: rateMic(levels).rating,
      mic_rated_at: new Date().toISOString(),
    })
    .eq("user_id", user.id)
  if (error) return { error: /mic_/.test(error.message) ? "Mic check is not set up in the database yet." : error.message }
  revalidatePath("/mic-check")
  return { error: null }
}
