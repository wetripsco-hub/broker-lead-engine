import { NextRequest, NextResponse } from "next/server"
import { randomUUID } from "crypto"
import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { fetchAll } from "@/lib/supabase/fetch-all"
import { IMPORT_MAX_BYTES, parseCompanyFile } from "@/lib/campaigns/import"

// Admin only. Two steps with the same file: mode "preview" counts what would happen and writes
// nothing; mode "import" adds the companies to the campaign as leads (optionally assigned).
export async function POST(req: NextRequest) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const admin = createAdminClient()
  if (!user || !(await isAdminInDb(admin, user.id))) {
    return NextResponse.json({ error: "Admin access required" }, { status: 403 })
  }

  const form = await req.formData()
  const file = form.get("file")
  const campaignId = String(form.get("campaignId") ?? "")
  const mode = form.get("mode") === "import" ? "import" : "preview"
  const agentIdRaw = String(form.get("agentId") ?? "")
  const agentId = /^[0-9a-f-]{36}$/i.test(agentIdRaw) ? agentIdRaw : null

  if (!(file instanceof File)) return NextResponse.json({ error: "Choose a file" }, { status: 400 })
  if (file.size > IMPORT_MAX_BYTES) return NextResponse.json({ error: "File is too big (max 5 MB)" }, { status: 400 })
  if (!/^[0-9a-f-]{36}$/i.test(campaignId)) return NextResponse.json({ error: "Choose a campaign" }, { status: 400 })

  const { data: campaign } = await (admin.from("campaigns") as any).select("id, name").eq("id", campaignId).maybeSingle()
  if (!campaign) return NextResponse.json({ error: "Campaign not found" }, { status: 404 })
  if (agentId) {
    const { data: agent } = await (admin.from("agents") as any).select("id").eq("id", agentId).eq("active", true).maybeSingle()
    if (!agent) return NextResponse.json({ error: "Agent not found" }, { status: 404 })
  }

  const parsed = await parseCompanyFile(Buffer.from(await file.arrayBuffer()), file.name)
  if (parsed.error) return NextResponse.json({ error: parsed.error }, { status: 400 })

  // What this campaign already has (so a second upload of the same list adds nothing twice),
  // and the do-not-call numbers (never added).
  const [existing, dnc] = await Promise.all([
    fetchAll<any>(() =>
      (admin.from("leads") as any).select("id, brokers ( phone_e164, email )").eq("campaign_id", campaignId).order("id"),
    ),
    fetchAll<any>(() => (admin.from("do_not_call_numbers") as any).select("id, phone").order("id")),
  ])
  const havePhones = new Set<string>()
  const haveEmails = new Set<string>()
  for (const l of existing) {
    if (l.brokers?.phone_e164) havePhones.add(l.brokers.phone_e164)
    if (l.brokers?.email) haveEmails.add(String(l.brokers.email).toLowerCase())
  }
  const dncPhones = new Set<string>(dnc.map((d: { phone: string }) => d.phone))

  const ready: typeof parsed.rows = []
  const seen = new Set<string>()
  let duplicatesInFile = 0
  let alreadyInCampaign = 0
  let onDnc = 0
  for (const r of parsed.rows) {
    const key = r.phoneE164 ?? `e:${r.email}`
    if (seen.has(key)) {
      duplicatesInFile++
      continue
    }
    seen.add(key)
    if (r.phoneE164 && dncPhones.has(r.phoneE164)) {
      onDnc++
      continue
    }
    if ((r.phoneE164 && havePhones.has(r.phoneE164)) || (r.email && haveEmails.has(r.email))) {
      alreadyInCampaign++
      continue
    }
    ready.push(r)
  }

  const summary = {
    campaign: campaign.name as string,
    rowsInFile: parsed.rows.length + parsed.invalid.length,
    ready: ready.length,
    duplicatesInFile,
    alreadyInCampaign,
    onDnc,
    invalid: parsed.invalid.length,
    invalidSample: parsed.invalid.slice(0, 10),
    withoutPhone: ready.filter((r) => !r.phoneE164).length,
  }
  if (mode === "preview") return NextResponse.json({ error: null, ...summary })

  // Import: a broker row per company; the database creates its lead in this campaign.
  const ids: string[] = []
  for (let i = 0; i < ready.length; i += 500) {
    const chunk = ready.slice(i, i + 500).map((r) => {
      const id = randomUUID()
      ids.push(id)
      return {
        id,
        campaign_id: campaignId,
        company_name: r.company,
        contact_name: r.contact,
        email: r.email,
        phone: r.phone,
        phone_e164: r.phoneE164,
      }
    })
    const { error } = await (admin.from("brokers") as any).insert(chunk)
    if (error) {
      return NextResponse.json(
        { error: `Stopped after ${i} companies: ${error.message}`, ...summary, imported: i },
        { status: 500 },
      )
    }
  }

  if (agentId) {
    for (let i = 0; i < ids.length; i += 100) {
      const { error } = await (admin.from("leads") as any)
        .update({ assigned_agent_id: agentId })
        .eq("campaign_id", campaignId)
        .in("broker_id", ids.slice(i, i + 100))
      if (error) return NextResponse.json({ error: `Added, but could not assign: ${error.message}`, ...summary, imported: ids.length }, { status: 500 })
    }
  }

  revalidatePath("/leads")
  revalidatePath("/campaigns")
  return NextResponse.json({ error: null, ...summary, imported: ids.length, assigned: agentId ? ids.length : 0 })
}
