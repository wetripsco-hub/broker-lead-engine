import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { todayIn } from "@/lib/commission"
import { buildAgentEarnings, type CustomerRow, type EntryRow, type PaymentRow } from "@/lib/earnings"
import { LAUNCH_OFFER, salaryReviewEligible, salaryReviewGaps, toCommissionLevels } from "@/lib/agent-terms"
import { loadAgreement } from "@/lib/agreement/admin"
import { loadAllTerms, loadDefaultTemplate } from "@/lib/agent-terms-server"
import { noticeBlock, noticeState, type BlockContext, type NoticeRow } from "@/lib/notices"
import { practiceSections, sectionItemIds } from "@/lib/practice/units"
import { formatPkt } from "@/lib/presence"
import { AgentsClient, type AgentEarningsBrief, type AgentCallCounts, type AgentPracticeBrief } from "./agents-client"
import type { NoticeTemplate, NoticeView, SectionOption } from "./notice-modal"

export default async function AgentsPage({ searchParams }: { searchParams: Promise<{ fromAgreement?: string; notice?: string; about?: string }> }) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  // Server-side gate — the sidebar hides this link for agents, but that
  // alone doesn't stop a direct URL visit.
  if (user.app_metadata?.role !== "admin") redirect("/leads")

  // select("*") so a column whose migration isn't applied yet just comes back
  // missing instead of failing the whole page. Deleted agents (kept for their
  // history) are hidden.
  const [{ data: agentsRaw }, lastSignIn] = await Promise.all([
    supabase.from("agents").select("*").order("created_at", { ascending: true }),
    lastSignInByUser(),
  ])
  const agents = ((agentsRaw ?? []) as any[])
    .filter((a) => !a.deleted_at)
    .map((a) => ({
      id: a.id as string,
      name: a.name as string,
      email: (a.email ?? null) as string | null,
      active: a.active as boolean,
      created_at: a.created_at as string,
      onboarding_completed_at: (a.onboarding_completed_at ?? null) as string | null,
      // null = the SMS column is not in the database yet.
      sms_enabled: (a.sms_enabled ?? null) as boolean | null,
      // undefined = the mic-check column is not in the database yet.
      mic_checked_at: (a.mic_checked_at === undefined ? undefined : (a.mic_checked_at ?? null)) as string | null | undefined,
      mic_speech_db: (a.mic_speech_db ?? null) as number | null,
      mic_noise_db: (a.mic_noise_db ?? null) as number | null,
      mic_rating: (a.mic_rating ?? null) as string | null,
      last_seen_at: (a.last_seen_at ?? null) as string | null,
      last_signed_out_at: (a.last_signed_out_at ?? null) as string | null,
      last_sign_in_at: lastSignIn.get(a.user_id) ?? null,
      ip_timezone: (a.ip_timezone ?? null) as string | null,
      ip_country: (a.ip_country ?? null) as string | null,
      ip_city: (a.ip_city ?? null) as string | null,
      ip_location_at: (a.ip_location_at ?? null) as string | null,
    }))

  const { data: leadCountsRaw } = await supabase
    .from("leads")
    .select("assigned_agent_id")
    .not("assigned_agent_id", "is", null)

  const leadCounts: Record<string, number> = {}
  for (const l of (leadCountsRaw ?? []) as Array<{ assigned_agent_id: string }>) {
    leadCounts[l.assigned_agent_id] = (leadCounts[l.assigned_agent_id] ?? 0) + 1
  }

  // Calls made by each agent (outbound calls logged in outreach_events): total, today (Pakistan time), answered.
  const todayStart = `${todayIn()}T00:00:00+05:00`
  const callCounts: Record<string, AgentCallCounts> = {}
  await Promise.all(
    agents.map(async (a) => {
      const base = () =>
        (supabase.from("outreach_events") as any)
          .select("id", { count: "exact", head: true })
          .eq("agent_id", a.id)
          .eq("channel", "call")
          .eq("direction", "outbound")
      const [total, today, answered] = await Promise.all([
        base(),
        base().gte("occurred_at", todayStart),
        base().eq("status", "answered"),
      ])
      callCounts[a.id] = { total: total.count ?? 0, today: today.count ?? 0, answered: answered.count ?? 0 }
    }),
  )

  // Earnings per agent (level, active customers, this month, next payout, total so far).
  // Tables missing (migration not run) just mean no earnings line.
  const [{ data: customersRaw }, { data: paymentsRaw }, { data: entriesRaw }, termsByAgent, defaultTerms] = await Promise.all([
    (supabase.from("customers") as any).select("*"),
    (supabase.from("customer_payments") as any).select("id, customer_id, received_at, amount_usd, covers"),
    (supabase.from("commission_entries") as any).select("*"),
    loadAllTerms(supabase as any).catch(() => new Map()),
    loadDefaultTemplate(supabase as any).catch(() => ({ ...LAUNCH_OFFER, id: null, name: "Launch offer" })),
  ])
  const today = todayIn()
  const earnings: Record<string, AgentEarningsBrief> = {}
  for (const a of (agentsRaw ?? []) as any[]) {
    if (a.deleted_at) continue
    const terms = termsByAgent.get(a.id) ?? { ...LAUNCH_OFFER, effective_date: null }
    const e = buildAgentEarnings(
      { id: a.id, comp_type: a.comp_type ?? "commission", custom_rate: a.custom_rate ?? null },
      (customersRaw ?? []) as CustomerRow[],
      (paymentsRaw ?? []) as PaymentRow[],
      (entriesRaw ?? []) as EntryRow[],
      today,
      toCommissionLevels(terms.levels),
    )
    earnings[a.id] = {
      terms,
      hasStoredTerms: termsByAgent.has(a.id),
      planCounts: e.planCounts,
      salaryEligible: salaryReviewEligible(terms.salary_rule, e.planCounts),
      salaryGaps: salaryReviewGaps(terms.salary_rule, e.planCounts),
      levelName: e.level.name,
      levelEmoji: e.level.emoji,
      rate: e.rate,
      customRate: e.customRate,
      activeCustomers: e.activeCustomers,
      thisMonthCents: e.summary.thisMonthEarnedCents,
      nextPayoutDate: e.summary.nextPayoutDate,
      nextPayoutCents: e.summary.nextPayoutCents,
      totalSoFarCents: e.summary.totalSoFarCents,
      compType: a.comp_type === "salary_plus_commission" ? "salary_plus_commission" : "commission",
      customRateValue: a.custom_rate === null || a.custom_rate === undefined ? null : Number(a.custom_rate),
    }
  }

  // Coming from Recruiter > Agreements: open the add-agent form with the signer name and email filled in.
  const { fromAgreement, notice: openNoticeFor, about } = await searchParams
  let prefill: { agreementId: string; name: string; email: string } | null = null
  if (fromAgreement) {
    const row = await loadAgreement(fromAgreement).catch(() => null)
    if (row && row.status === "signed") prefill = { agreementId: row.id, name: row.full_name, email: row.email }
  }

  // Notices, saved messages and script practice (tables missing = nothing shown).
  const [noticesRes, templatesRes, attemptsRes] = await Promise.all([
    (supabase.from("agent_notices") as any).select("*").order("created_at", { ascending: false }).limit(400),
    (supabase.from("notice_templates") as any).select("id, name, title, message").order("name", { ascending: true }),
    (supabase.from("practice_attempts") as any)
      .select("agent_id, item_id, accuracy, passed, created_at")
      .order("created_at", { ascending: false })
      .limit(5000),
  ])
  const allNotices = ((noticesRes.data ?? []) as NoticeRow[])
  const attempts = ((attemptsRes.data ?? []) as Array<{ agent_id: string; item_id: string; accuracy: number | string; passed: boolean; created_at: string }>)
  const itemsBySection = sectionItemIds()
  const totalItems = Object.values(itemsBySection).reduce((n, ids) => n + ids.length, 0)
  const nowDate = new Date()

  const notices: Record<string, NoticeView[]> = {}
  const practice: Record<string, AgentPracticeBrief> = {}
  for (const a of agents) {
    const mine = allNotices.filter((n) => n.agent_id === a.id)
    const myAttempts = attempts.filter((t) => t.agent_id === a.id)
    const ctx: BlockContext = {
      now: nowDate,
      passedAttempts: myAttempts.filter((t) => t.passed).map((t) => ({ item_id: t.item_id, created_at: t.created_at })),
      sectionItems: itemsBySection,
      micCheckedAt: a.mic_checked_at ?? null,
    }
    notices[a.id] = mine.slice(0, 8).map((n) => ({
      id: n.id,
      title: n.title,
      message: n.message,
      display: n.display === "popup" ? "popup" : n.display === "both" ? "both" : "ticker",
      created_at: n.created_at,
      acknowledged_at: n.acknowledged_at,
      state: noticeState(n, ctx),
      blockText: noticeBlock(n, ctx, formatPkt).message,
    }))
    practice[a.id] = {
      attempts: myAttempts.length,
      passedItems: new Set(myAttempts.filter((t) => t.passed).map((t) => t.item_id)).size,
      totalItems,
      lastAt: myAttempts[0]?.created_at ?? null,
      lastAccuracy: myAttempts[0] ? Number(myAttempts[0].accuracy) : null,
    }
  }
  const templates = ((templatesRes.data ?? []) as NoticeTemplate[])
  const sections: SectionOption[] = practiceSections().map((s) => ({ id: s.id, title: s.title, parts: s.items.length }))

  return (
    <div className="p-3 sm:p-6 max-w-4xl mx-auto">
      <AgentsClient
        notices={notices}
        noticeTemplates={templates}
        noticeSections={sections}
        practice={practice}
        openNoticeFor={openNoticeFor ?? null}
        noticePrefill={about ?? null}
        prefill={prefill}
        agents={agents}
        leadCounts={leadCounts}
        callCounts={callCounts}
        earnings={earnings}
        defaultTerms={{ levels: defaultTerms.levels, salary_rule: defaultTerms.salary_rule, offer_label: defaultTerms.offer_label, effective_date: null, notes: defaultTerms.notes }}
      />
    </div>
  )
}

/** Last successful sign-in per auth user (Supabase Auth keeps it; the agents table doesn't). */
async function lastSignInByUser(): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  try {
    const { data } = await createAdminClient().auth.admin.listUsers({ page: 1, perPage: 1000 })
    for (const u of data?.users ?? []) if (u.last_sign_in_at) out.set(u.id, u.last_sign_in_at)
  } catch {
    /* page still works without it */
  }
  return out
}
