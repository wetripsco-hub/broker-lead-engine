"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"

/** The agent clicked "I have read this" on a popup. Only their own notice can be marked. */
export async function acknowledgeNotice(noticeId: string): Promise<{ error: string | null }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return { error: "Not signed in" }
  if (typeof noticeId !== "string" || noticeId.length > 64) return { error: "Unknown notice" }

  // RLS: an agent only gets their own notices back, so this proves ownership.
  const { data: own } = await (supabase.from("agent_notices") as any).select("id").eq("id", noticeId).maybeSingle()
  if (!own) return { error: "Unknown notice" }

  const { error } = await (createAdminClient().from("agent_notices") as any)
    .update({ acknowledged_at: new Date().toISOString() })
    .eq("id", noticeId)
    .is("acknowledged_at", null)
  if (error) return { error: error.message }
  revalidatePath("/", "layout")
  return { error: null }
}
