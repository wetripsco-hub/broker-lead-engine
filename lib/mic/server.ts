// Server-side mic-check rule for placing calls. Agents only; admins are never blocked.
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { micStatus } from "@/lib/mic/check"

/** Message to show when this agent must pass the mic check first, else null. For a user known to be an agent. */
export async function micBlockForAgent(userId: string): Promise<string | null> {
  const { data } = await (createAdminClient().from("agents") as any).select("*").eq("user_id", userId).maybeSingle()
  if (!data) return null // no agent row: other checks deal with it
  const s = micStatus(data.mic_checked_at as string | null | undefined, new Date())
  return s.blocked ? s.message : null
}

/** Same, but looks the role up first (admins pass). */
export async function micBlockForUser(userId: string): Promise<string | null> {
  if (await isAdminInDb(createAdminClient(), userId)) return null
  return micBlockForAgent(userId)
}
