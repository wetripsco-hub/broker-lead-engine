// Agent only: the admin's notices for THIS agent, as a ticker across the top and popups.
// Server-rendered from the agent's own rows (RLS), so another agent's notices never reach the browser.
// If the notices table isn't there yet (migration not run) nothing is shown.

import { createClient } from "@/lib/supabase/server"
import { buildAgentBanner, type NoticeRow } from "@/lib/notices"
import { blockContext } from "@/lib/notices-server"
import { formatPkt } from "@/lib/presence"
import { NoticeTicker } from "./notice-ticker"
import { NoticePopups } from "./notice-popups"

export async function AgentNotices({ agentId }: { agentId: string }) {
  const supabase = await createClient()
  const { data, error } = await (supabase.from("agent_notices") as any)
    .select("*")
    .eq("agent_id", agentId)
    .is("ended_at", null)
    .order("created_at", { ascending: false })
    .limit(20)
  if (error || !data?.length) return null

  const rows = data as NoticeRow[]
  const ctx = await blockContext(supabase as any, agentId, rows)
  const banner = buildAgentBanner(rows, ctx, formatPkt)
  if (banner.ticker.length === 0 && banner.popups.length === 0) return null

  return (
    <>
      <NoticeTicker items={banner.ticker} />
      <NoticePopups popups={banner.popups} />
    </>
  )
}
