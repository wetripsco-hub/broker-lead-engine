import Link from "next/link"
import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { brokersWithPhone } from "@/lib/dnc"
import { formatPhoneDisplay, toE164 } from "@/lib/phone"
import { StopCallsButton } from "@/components/dnc/stop-calls-button"
import { AddNumberForm } from "./add-number-form"

export const dynamic = "force-dynamic"

const DAYS = 14
const OFTEN = 4

const when = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "Asia/Karachi" }).format(new Date(iso))

interface CallRow {
  lead_id: string | null
  direct_number_e164: string | null
  occurred_at: string
  agents: { name: string } | null
  leads: { brokers: { company_name: string | null; phone: string | null; phone_e164: string | null } | null } | null
}

export default async function DoNotCallPage() {
  const {
    data: { user },
  } = await (await createClient()).auth.getUser()
  if (!user) redirect("/login")
  const admin = createAdminClient()
  if (!(await isAdminInDb(admin, user.id))) redirect("/leads")

  const { data: listRaw } = await (admin.from("do_not_call_numbers") as any).select("id, phone, reason, added_at").order("added_at", { ascending: false }).limit(500)
  const list = (listRaw ?? []) as Array<{ id: string; phone: string; reason: string | null; added_at: string }>
  const companies = await Promise.all(list.map(async (n) => (await brokersWithPhone(n.phone)).map((b) => b.company).filter(Boolean).join(", ")))

  // Numbers called again and again lately, so a complaint is easy to trace.
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString()
  const calls: CallRow[] = []
  for (let from = 0; from < 10_000; from += 1000) {
    const { data } = await (admin.from("outreach_events") as any)
      .select("lead_id, direct_number_e164, occurred_at, agents ( name ), leads ( brokers ( company_name, phone, phone_e164 ) )")
      .eq("channel", "call")
      .eq("direction", "outbound")
      .gte("occurred_at", since)
      .order("occurred_at", { ascending: false })
      .range(from, from + 999)
    calls.push(...((data ?? []) as CallRow[]))
    if (!data || data.length < 1000) break
  }
  const byPhone = new Map<string, { company: string; count: number; last: string; agents: Set<string>; leadId: string | null }>()
  for (const c of calls) {
    const b = c.leads?.brokers
    const phone = toE164(b?.phone_e164) ?? toE164(b?.phone) ?? c.direct_number_e164
    if (!phone) continue
    const row = byPhone.get(phone) ?? { company: "", count: 0, last: c.occurred_at, agents: new Set<string>(), leadId: null }
    row.count++
    row.company ||= b?.company_name ?? ""
    row.leadId ||= c.lead_id
    if (c.agents?.name) row.agents.add(c.agents.name.split(" ")[0])
    byPhone.set(phone, row)
  }
  const listed = new Set(list.map((n) => n.phone))
  const often = [...byPhone.entries()]
    .filter(([phone, r]) => r.count >= OFTEN && !listed.has(phone))
    .sort((a, b) => b[1].count - a[1].count)
    .slice(0, 30)

  return (
    <div className="mx-auto max-w-4xl space-y-6 p-3 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Do Not Call</h1>
        <p className="mt-1 text-sm text-muted-foreground">No agent can call or text a number on this list, even if the lead is assigned to them.</p>
      </div>

      <AddNumberForm />

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Blocked numbers ({list.length})</h2>
        {list.length === 0 ? (
          <p className="rounded-lg border bg-card px-4 py-6 text-center text-sm text-muted-foreground">No numbers are blocked.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {list.map((n, i) => (
              <li key={n.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="mr-auto min-w-0">
                  <p className="text-sm font-medium">
                    {formatPhoneDisplay(n.phone)}
                    {companies[i] && <span className="ml-2 font-normal text-muted-foreground">{companies[i]}</span>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {n.reason ?? "No reason"} · added {when(n.added_at)}
                  </p>
                </div>
                <StopCallsButton phone={n.phone} stopped name={companies[i] || n.phone} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2">
        <h2 className="text-sm font-semibold">Called {OFTEN} times or more in the last {DAYS} days</h2>
        {often.length === 0 ? (
          <p className="rounded-lg border bg-card px-4 py-6 text-center text-sm text-muted-foreground">None.</p>
        ) : (
          <ul className="divide-y rounded-lg border bg-card">
            {often.map(([phone, r]) => (
              <li key={phone} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="mr-auto min-w-0">
                  <p className="text-sm font-medium">
                    {r.leadId ? (
                      <Link href={`/leads/${r.leadId}`} className="hover:underline">
                        {r.company || formatPhoneDisplay(phone)}
                      </Link>
                    ) : (
                      r.company || formatPhoneDisplay(phone)
                    )}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {formatPhoneDisplay(phone)} · {r.count} calls · {[...r.agents].join(", ")} · last {when(r.last)}
                  </p>
                </div>
                <StopCallsButton phone={phone} stopped={false} name={r.company || phone} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  )
}
