import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { formatPhoneDisplay } from "@/lib/phone"
import { voiceNumberFor, type Campaign } from "@/lib/campaigns"
import { NewCampaignForm } from "./new-campaign-form"
import { CampaignCard } from "./campaign-card"

export const dynamic = "force-dynamic"

export default async function CampaignsPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const admin = createAdminClient()
  if (!(await isAdminInDb(admin, user.id))) redirect("/dashboard")

  const [{ data: campaignRows }, { data: agentRows }] = await Promise.all([
    (admin.from("campaigns") as any).select("id, name, caller_number, script, is_default").order("is_default", { ascending: false }).order("created_at", { ascending: true }),
    (admin.from("agents") as any).select("id, name").eq("active", true).order("name", { ascending: true }),
  ])
  const campaigns = (campaignRows ?? []) as Campaign[]
  const agents = (agentRows ?? []) as Array<{ id: string; name: string }>

  const counts = await Promise.all(
    campaigns.map(async (c) => {
      const [total, unassigned] = await Promise.all([
        (admin.from("leads") as any).select("id", { count: "exact", head: true }).eq("campaign_id", c.id),
        (admin.from("leads") as any).select("id", { count: "exact", head: true }).eq("campaign_id", c.id).is("assigned_agent_id", null),
      ])
      return [c.id, { total: total.count ?? 0, unassigned: unassigned.count ?? 0 }] as const
    }),
  )
  const countOf = new Map(counts)

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-3 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Campaigns</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Each campaign has its own leads, calling script and calling number. Agents get leads from any campaign
          when you assign them, and the call uses that lead&apos;s campaign automatically.
        </p>
      </div>

      <NewCampaignForm />

      <div className="space-y-4">
        {campaigns.map((c) => (
          <CampaignCard
            key={c.id}
            campaign={c}
            total={countOf.get(c.id)?.total ?? 0}
            unassigned={countOf.get(c.id)?.unassigned ?? 0}
            agents={agents}
            effectiveNumber={formatPhoneDisplay(voiceNumberFor(c))}
          />
        ))}
      </div>
    </div>
  )
}
