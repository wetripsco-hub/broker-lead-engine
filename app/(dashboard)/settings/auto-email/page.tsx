import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { loadSettings } from "@/lib/auto-email"
import { dueFollowUps } from "@/lib/auto-email/follow-ups"
import { AutoEmailClient } from "./auto-email-client"

export const dynamic = "force-dynamic"

export default async function AutoEmailSettingsPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  if (user.app_metadata?.role !== "admin") redirect("/leads")

  const admin = createAdminClient()
  const settings = await loadSettings()

  const [{ data: tpl }, { data: camps }, { data: agents }, { data: runs }, { data: pend }, due] = await Promise.all([
    (admin.from("email_templates") as any).select("id, name").order("name"),
    (admin.from("campaigns") as any).select("id, name").order("name"),
    (admin.from("agents") as any).select("id, name").order("name"),
    (admin.from("auto_email_runs") as any)
      .select("*")
      .order("created_at", { ascending: false })
      .limit(40),
    (admin as any).rpc("auto_email_pending_by_state", { p_campaign: settings.campaignId }),
    dueFollowUps(admin, settings).then((d) => d.length, () => null),
  ])
  const waiting = ((pend ?? []) as Array<{ n: number }>).reduce((a, r) => a + Number(r.n), 0)

  return (
    <div className="p-3 sm:p-6 max-w-2xl mx-auto">
      <AutoEmailClient
        settings={settings}
        templates={(tpl ?? []) as Array<{ id: string; name: string }>}
        campaigns={(camps ?? []) as Array<{ id: string; name: string }>}
        agents={(agents ?? []) as Array<{ id: string; name: string }>}
        runs={(runs ?? []) as Array<{ run_date: string; slot_hour: number; tz: string; planned: number; sent: number; failed: number; note: string | null; created_at: string; kind?: string }>}
        waiting={waiting}
        due={due}
      />
    </div>
  )
}
