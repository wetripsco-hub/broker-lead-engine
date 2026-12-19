"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { toE164 } from "@/lib/phone"
import { CAMPAIGN_NAME_MAX, CAMPAIGN_SCRIPT_MAX } from "@/lib/campaigns"

async function isAdmin(): Promise<boolean> {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser()
  return !!user && (await isAdminInDb(createAdminClient(), user.id))
}

function refresh() {
  revalidatePath("/campaigns")
  revalidatePath("/leads")
}

export async function createCampaign(name: string): Promise<{ error: string | null }> {
  if (!(await isAdmin())) return { error: "Admin access required" }
  const n = name.replace(/\s+/g, " ").trim()
  if (!n) return { error: "Enter a name" }
  if (n.length > CAMPAIGN_NAME_MAX) return { error: `Name is too long (max ${CAMPAIGN_NAME_MAX})` }
  const { error } = await (createAdminClient().from("campaigns") as any).insert({ name: n })
  if (error) return { error: error.code === "23505" ? "A campaign with this name already exists" : error.message }
  refresh()
  return { error: null }
}

export async function updateCampaign(
  id: string,
  input: { name: string; callerNumber: string; script: string },
): Promise<{ error: string | null }> {
  if (!(await isAdmin())) return { error: "Admin access required" }
  const name = input.name.replace(/\s+/g, " ").trim()
  if (!name) return { error: "Enter a name" }
  if (name.length > CAMPAIGN_NAME_MAX) return { error: `Name is too long (max ${CAMPAIGN_NAME_MAX})` }
  const rawNumber = input.callerNumber.trim()
  const callerNumber = rawNumber ? toE164(rawNumber) : null
  if (rawNumber && !callerNumber) return { error: "That phone number is not valid" }
  if (input.script.length > CAMPAIGN_SCRIPT_MAX) return { error: "Script is too long" }

  const { error } = await (createAdminClient().from("campaigns") as any)
    .update({ name, caller_number: callerNumber, script: input.script.trim() || null })
    .eq("id", id)
  if (error) return { error: error.code === "23505" ? "A campaign with this name already exists" : error.message }
  refresh()
  return { error: null }
}

/** Only an empty campaign that is not the default one. */
export async function deleteCampaign(id: string): Promise<{ error: string | null }> {
  if (!(await isAdmin())) return { error: "Admin access required" }
  const admin = createAdminClient()
  const { data: c } = await (admin.from("campaigns") as any).select("is_default").eq("id", id).maybeSingle()
  if (!c) return { error: "Campaign not found" }
  if (c.is_default) return { error: "The main campaign cannot be deleted" }
  const { count } = await (admin.from("leads") as any).select("id", { count: "exact", head: true }).eq("campaign_id", id)
  if ((count ?? 0) > 0) return { error: "This campaign still has leads. Delete or move them first." }
  const { count: brokerCount } = await (admin.from("brokers") as any).select("id", { count: "exact", head: true }).eq("campaign_id", id)
  if ((brokerCount ?? 0) > 0) return { error: "This campaign still has company records. Delete its leads permanently first." }
  const { error } = await (admin.from("campaigns") as any).delete().eq("id", id)
  if (error) return { error: error.message }
  refresh()
  return { error: null }
}
