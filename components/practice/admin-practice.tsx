import Link from "next/link"
import { headers } from "next/headers"
import { voiceNumberFor } from "@/lib/campaigns"
import { isLocalApp } from "@/lib/copilot/local-app"
import { formatPhoneDisplay } from "@/lib/phone"
import type { createClient } from "@/lib/supabase/server"
import { PracticeCall, type PracticeLead } from "./practice-call"

interface Row {
  id: string
  campaigns: { id: string; name: string; script: string | null; is_default: boolean; caller_number: string | null } | null
  brokers: { company_name: string; contact_name: string | null }
}

/** One demo lead per campaign ("Demo Test …"), so practice never uses a real customer's name. */
async function practiceLeads(supabase: Awaited<ReturnType<typeof createClient>>): Promise<PracticeLead[]> {
  const [{ data }, { data: cb }] = await Promise.all([
    (supabase.from("leads") as any)
      .select("id, campaigns ( id, name, script, is_default, caller_number ), brokers!inner ( company_name, contact_name )")
      .ilike("brokers.company_name", "Demo Test%")
      .order("created_at")
      .limit(50),
    (supabase.from("app_settings") as any).select("value").eq("key", "callback_phone").maybeSingle(),
  ])
  const office = typeof cb?.value === "string" ? cb.value : ""
  const perCampaign = new Map<string, PracticeLead>()
  for (const { id, campaigns: c, brokers: b } of (data ?? []) as Row[]) {
    const phone = office || voiceNumberFor(c)
    if (c && !perCampaign.has(c.id)) {
      perCampaign.set(c.id, {
        leadId: id,
        campaign: c.name,
        company: b.company_name,
        contactName: b.contact_name,
        callbackPhone: phone ? formatPhoneDisplay(phone) : null,
        campaignScript: c.is_default ? c.script : (c.script ?? ""),
      })
    }
  }
  return [...perCampaign.values()]
}

export async function AdminPractice({ supabase, userId }: { supabase: Awaited<ReturnType<typeof createClient>>; userId: string }) {
  const local = isLocalApp(await headers())
  const [leads, { data: me }] = local
    ? await Promise.all([practiceLeads(supabase), (supabase.from("agents") as any).select("name").eq("user_id", userId).maybeSingle()])
    : [[], { data: null }]

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-3 sm:p-6">
      <div className="max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">Practice call</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Claude picks up as the customer and talks to you, while the live copilot writes your next line, just as on a real call. No phone number is dialled.
        </p>
      </div>
      {!local ? (
        <p className="max-w-xl rounded-md border bg-muted/40 px-3 py-2 text-sm">
          Practice calls run on your own Claude login, so they work only in the app on your computer: open http://localhost:3000/practice there.
        </p>
      ) : leads.length ? (
        <PracticeCall leads={leads} agentName={me?.name ?? null} />
      ) : (
        <p className="max-w-xl rounded-md border bg-muted/40 px-3 py-2 text-sm">
          There is no demo lead yet. Add a lead whose company name starts with &quot;Demo Test&quot;.
        </p>
      )}
      <p className="text-sm text-muted-foreground">
        Looking for your agents&apos; script practice? Their results are on the{" "}
        <Link href="/agents" className="underline underline-offset-2">
          Agents
        </Link>{" "}
        page.
      </p>
    </div>
  )
}
