"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { validateRating } from "@/lib/calls/rating"

/** Admin only: set (1-5) or clear (null) the star rating of a call. Row-level security is a second lock. */
export async function rateCall(eventId: string, rating: number | null, note: string): Promise<{ error: string | null }> {
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return { error: "Unknown call" }
  const parsed = validateRating(rating)
  if (!parsed.ok) return { error: parsed.error }

  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user || !(await isAdminInDb(createAdminClient(), user.id))) return { error: "Admin access required" }

  const table = supabase.from("call_ratings") as any
  if (parsed.value === null) {
    const { error } = await table.delete().eq("event_id", eventId)
    if (error) return { error: error.message }
  } else {
    const { error } = await table.upsert(
      { event_id: eventId, rating: parsed.value, note: note.trim().slice(0, 500) || null, rated_by: user.id, rated_at: new Date().toISOString() },
      { onConflict: "event_id" },
    )
    if (error) return { error: /call_ratings/.test(error.message) ? "Ratings are not set up in the database yet." : error.message }
  }
  revalidatePath("/calls")
  return { error: null }
}
