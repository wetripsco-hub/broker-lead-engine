// Do-not-call list, matched on the phone number so it holds for every lead and every agent.
// Server only: reads and writes with the service role; callers check who is asking.
import { createAdminClient } from "@/lib/supabase/admin"
import { toE164 } from "@/lib/phone"

export const DNC_MESSAGE = "This number is on the Do Not Call list. Calls are blocked."

export async function isOnDncList(phone: string | null | undefined): Promise<boolean> {
  const e164 = toE164(phone)
  if (!e164) return false
  const { data } = await (createAdminClient().from("do_not_call_numbers") as any).select("id").eq("phone", e164).maybeSingle()
  return !!data
}

export interface DncBroker {
  brokerId: string
  company: string | null
}

/** Brokers with this number. Stored phones are formatted in many ways, so search loosely and then compare exactly. */
export async function brokersWithPhone(e164: string): Promise<DncBroker[]> {
  const d = e164.replace(/\D/g, "").slice(-10)
  const loose = `*${d.slice(0, 3)}*${d.slice(3, 6)}*${d.slice(6)}*`
  const { data } = await (createAdminClient().from("brokers") as any)
    .select("id, company_name, phone, phone_e164")
    .or(`phone_e164.eq.${e164},phone.ilike.${loose}`)
    .limit(100)
  return ((data ?? []) as Array<{ id: string; company_name: string | null; phone: string | null; phone_e164: string | null }>)
    .filter((b) => toE164(b.phone_e164) === e164 || toE164(b.phone) === e164)
    .map((b) => ({ brokerId: b.id, company: b.company_name }))
}

/** Sets or clears the flag on every lead that has this number. */
export async function flagLeads(e164: string, doNotCall: boolean): Promise<{ error: string | null; leads: number }> {
  const ids = (await brokersWithPhone(e164)).map((b) => b.brokerId)
  if (ids.length === 0) return { error: null, leads: 0 }
  const { data, error } = await (createAdminClient().from("leads") as any).update({ do_not_call: doNotCall }).in("broker_id", ids).select("id")
  return { error: error?.message ?? null, leads: data?.length ?? 0 }
}
