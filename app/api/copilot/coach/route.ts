import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { cleanAudit, COACH_AUDITS, missedChecks, usDay, type CallAudit } from "@/lib/copilot/audit"
import { runCoaching } from "@/lib/copilot/audit-run"
import { canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { failureText } from "@/lib/copilot/llm"
import { checkRateLimit } from "@/lib/copilot/server"

export const maxDuration = 60

// Admin only: "What should I fix next?" from the admin's own latest audited conversations.
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!(await isAdminInDb(createAdminClient(), user.id))) return NextResponse.json({ error: "Not found" }, { status: 404 })

  const { data: me } = await (supabase.from("agents") as any).select("id").eq("user_id", user.id).maybeSingle()
  if (!me) return NextResponse.json({ error: "No agent record", reason: "your account has no caller profile." }, { status: 400 })

  // Voicemails and phone menus say nothing about how you sell, so they are left out.
  const { data, error } = await (supabase.from("outreach_events") as any)
    .select("occurred_at, call_audits!inner ( audit )")
    .eq("agent_id", me.id)
    .eq("channel", "call")
    .eq("call_audits.audit->>kind", "conversation")
    .order("occurred_at", { ascending: false })
    .limit(COACH_AUDITS)
  if (error) {
    const reason = /call_audits/.test(error.message) ? "call audits are not set up in the database." : "the audits could not be read."
    return NextResponse.json({ error: "Audits unavailable", reason }, { status: 500 })
  }
  const items = ((data ?? []) as Array<{ occurred_at: string; call_audits: { audit: unknown } }>)
    .map((r) => ({ date: usDay(new Date(r.occurred_at)).date, audit: cleanAudit(r.call_audits.audit) }))
    .filter((r): r is { date: string; audit: CallAudit } => r.audit !== null)
  if (items.length === 0) {
    return NextResponse.json({ error: "No audits", reason: "none of your own conversations has an audit yet." }, { status: 400 })
  }
  if (!checkRateLimit(`coach:${user.id}`, { max: 200, gapMs: 3_000 })) {
    return NextResponse.json({ error: "Busy", reason: "please wait a moment and try again." }, { status: 429 })
  }

  try {
    const { value, provider, note } = await runCoaching(items, await canUseClaudeLocal(request, user.id))
    return NextResponse.json({ ...value, provider, note, calls: items.length, missed: missedChecks(items.map((i) => i.audit)) })
  } catch (err) {
    return NextResponse.json({ error: "Coaching unavailable", reason: failureText(err) }, { status: 502 })
  }
}
