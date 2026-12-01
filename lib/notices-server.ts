// Server-side reads for admin notices: the call stop that is enforced when an agent places a call,
// and the context (passed practice parts, mic check) a training stop needs. Agents only; admins pass.

import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { sectionItemIds } from "@/lib/practice/units"
import { firstBlock, type BlockContext, type NoticeRow } from "@/lib/notices"
import { formatPkt } from "@/lib/presence"

type Db = { from: (t: string) => any }

/** Practice attempts that passed since `sinceIso` (the oldest notice that needs them). */
export async function passedAttemptsSince(db: Db, agentId: string, sinceIso: string) {
  const { data } = await db
    .from("practice_attempts")
    .select("item_id, created_at")
    .eq("agent_id", agentId)
    .eq("passed", true)
    .gte("created_at", sinceIso)
  return ((data ?? []) as Array<{ item_id: string; created_at: string }>)
}

/** Everything noticeBlock() needs for this agent's notices. */
export async function blockContext(db: Db, agentId: string, rows: NoticeRow[], now: Date = new Date()): Promise<BlockContext> {
  const training = rows.filter((n) => n.block_calls && n.block_until_training && !n.ended_at && !n.block_lifted_at)
  let passedAttempts: BlockContext["passedAttempts"] = []
  let micCheckedAt: string | null = null
  if (training.length) {
    const since = training.map((n) => n.created_at).sort()[0]
    const [attempts, agent] = await Promise.all([
      passedAttemptsSince(db, agentId, since),
      db.from("agents").select("mic_checked_at").eq("id", agentId).maybeSingle(),
    ])
    passedAttempts = attempts
    micCheckedAt = (agent?.data?.mic_checked_at as string | null | undefined) ?? null
  }
  return { now, passedAttempts, sectionItems: sectionItemIds(), micCheckedAt }
}

/** Why this agent may not place a call right now because of an admin notice, or null. Never throws. */
export async function noticeBlockForAgent(agentId: string, now: Date = new Date()): Promise<string | null> {
  try {
    const db = createAdminClient() as unknown as Db
    const { data, error } = await db
      .from("agent_notices")
      .select("*")
      .eq("agent_id", agentId)
      .eq("block_calls", true)
      .is("ended_at", null)
      .is("block_lifted_at", null)
    // Table missing (migration not run) or a read problem: don't block calls.
    if (error || !data?.length) return null
    const rows = data as NoticeRow[]
    const ctx = await blockContext(db, agentId, rows, now)
    return firstBlock(rows, ctx, formatPkt)?.status.message ?? null
  } catch {
    return null
  }
}

/** Same, from a user id: admins are never stopped, and an unknown agent isn't either. */
export async function noticeBlockForUser(userId: string): Promise<string | null> {
  const admin = createAdminClient()
  if (await isAdminInDb(admin, userId)) return null
  const { data } = await (admin.from("agents") as any).select("id").eq("user_id", userId).maybeSingle()
  return data ? noticeBlockForAgent((data as { id: string }).id) : null
}
