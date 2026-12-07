"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { toE164 } from "@/lib/phone"
import { flagLeads } from "@/lib/dnc"

async function isAdmin(): Promise<boolean> {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser()
  return !!user && (await isAdminInDb(createAdminClient(), user.id))
}

function refresh(leadId?: string) {
  revalidatePath("/do-not-call")
  revalidatePath("/leads")
  if (leadId) revalidatePath(`/leads/${leadId}`)
}

/** Puts a number on the list: no agent can call or text it, whoever the lead is assigned to. */
export async function stopCalls(input: { phone?: string; leadId?: string; reason?: string }): Promise<{ error: string | null; leads?: number }> {
  if (!(await isAdmin())) return { error: "Admin access required" }
  const admin = createAdminClient()
  let phone = toE164(input.phone)
  if (!phone && input.leadId) {
    const { data } = await (admin.from("leads") as any).select("brokers ( phone, phone_e164 )").eq("id", input.leadId).maybeSingle()
    phone = toE164(data?.brokers?.phone_e164) ?? toE164(data?.brokers?.phone)
  }
  // A lead without a usable number can still be flagged on its own.
  if (!phone && !input.leadId) return { error: "Enter a valid phone number" }

  if (input.leadId) {
    const { error } = await (admin.from("leads") as any).update({ do_not_call: true }).eq("id", input.leadId)
    if (error) return { error: error.message }
  }
  let leads = input.leadId ? 1 : 0
  if (phone) {
    const reason = input.reason?.trim().slice(0, 300) || "Stopped by admin"
    const { error } = await (admin.from("do_not_call_numbers") as any).upsert({ phone, reason }, { onConflict: "phone" })
    if (error) return { error: error.message }
    const flagged = await flagLeads(phone, true)
    // The list alone already blocks the calls; the flags are for what the screens show.
    leads = Math.max(leads, flagged.leads)
  }
  refresh(input.leadId)
  return { error: null, leads }
}

/** Takes a number (or one lead) off the list again. */
export async function allowCalls(input: { phone?: string; leadId?: string }): Promise<{ error: string | null }> {
  if (!(await isAdmin())) return { error: "Admin access required" }
  const admin = createAdminClient()
  let phone = toE164(input.phone)
  if (!phone && input.leadId) {
    const { data } = await (admin.from("leads") as any).select("brokers ( phone, phone_e164 )").eq("id", input.leadId).maybeSingle()
    phone = toE164(data?.brokers?.phone_e164) ?? toE164(data?.brokers?.phone)
  }
  if (input.leadId) {
    const { error } = await (admin.from("leads") as any).update({ do_not_call: false }).eq("id", input.leadId)
    if (error) return { error: error.message }
  }
  if (phone) {
    const { error } = await (admin.from("do_not_call_numbers") as any).delete().eq("phone", phone)
    if (error) return { error: error.message }
    const flagged = await flagLeads(phone, false)
    if (flagged.error) return { error: flagged.error }
  }
  refresh(input.leadId)
  return { error: null }
}
