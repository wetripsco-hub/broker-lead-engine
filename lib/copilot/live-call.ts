// Everything the live line needs to know about a call besides the conversation.
import type { createClient } from "@/lib/supabase/server"
import { loadCampaign, type Campaign } from "./campaign"
import { loadKnowledge } from "./kb"
import { forget, remember } from "./remember"
import { getCopilotContext } from "./server"
import type { CopilotContext } from "./types"

type Supabase = Awaited<ReturnType<typeof createClient>>

export interface LiveCallData {
  ctx: CopilotContext
  campaign: Campaign | null
  /** Empty for a campaign of another brand: the knowledge base is about LoadLinkers. */
  knowledge: string
}

const keyOf = (userId: string, leadId: string) => `call:${userId}:${leadId}`

/** A call starts: read the lead and the script again, they may have been changed since the last one. */
export const forgetCall = (userId: string, leadId: string) => void forget(keyOf(userId, leadId))

/**
 * Null when this user may not see the lead. `said` picks the parts of a very large knowledge base;
 * null (the local app) takes it as it is and remembers everything for 5 minutes, so only the start
 * of a call waits for the database.
 */
export function liveCallData(supabase: Supabase, userId: string, leadId: string, said: string | null): Promise<LiveCallData | null> {
  return remember(keyOf(userId, leadId), said === null ? 5 * 60_000 : 0, async () => {
    const [ctx, campaign, kb] = await Promise.all([
      getCopilotContext(supabase, userId, leadId),
      loadCampaign(supabase, leadId),
      loadKnowledge(supabase, said ?? ""),
    ])
    return ctx && { ctx, campaign, knowledge: campaign ? "" : kb.text }
  })
}
