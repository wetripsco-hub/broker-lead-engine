import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { MessagesClient } from "./messages-client"
import { SMS_INBOX_SELECT, maskSmsEventsForAgent } from "./mask-events"

export default async function MessagesPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  const isAdmin = await isAdminInDb(createAdminClient(), user.id)
  // Admins also get which agent sent each text (for the sections); agents' copy is unchanged.
  const select = isAdmin ? SMS_INBOX_SELECT.replace("from_number, to_number, read_at,", "from_number, to_number, read_at, agent_id, agents ( name ),") : SMS_INBOX_SELECT
  const { data } = await (supabase.from("outreach_events") as any).select(select).eq("channel", "sms").order("occurred_at", { ascending: true })

  // Agents never get a full number: masked here, on the server.
  const events = isAdmin ? ((data ?? []) as any[]) : maskSmsEventsForAgent((data ?? []) as any[])

  return (
    <div className="h-[calc(100vh-3rem)]">
      <MessagesClient initialEvents={events} isAdmin={isAdmin} />
    </div>
  )
}
