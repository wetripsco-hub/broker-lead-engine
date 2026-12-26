import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { loadCampaign } from "@/lib/copilot/campaign"
import { usDay } from "@/lib/copilot/audit"
import { runAudit } from "@/lib/copilot/audit-run"
import { canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { loadKnowledge } from "@/lib/copilot/kb"
import { failureText } from "@/lib/copilot/llm"
import { checkRateLimit } from "@/lib/copilot/server"

export const maxDuration = 60

interface CallRow {
  id: string
  lead_id: string
  occurred_at: string
  transcript: string | null
  ai_summary: string | null
  agents: { user_id: string | null } | null
  leads: {
    sms_consent_at: string | null
    do_not_call: boolean | null
    brokers: { company_name: string | null; contact_name: string | null; state: string | null; mc_status: string | null } | null
  } | null
}

// Admin only: audits one call and saves the result. The outcome is never changed here.
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!(await isAdminInDb(createAdminClient(), user.id))) return NextResponse.json({ error: "Not found" }, { status: 404 })

  let body: { eventId?: unknown; transcript?: unknown }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const eventId = typeof body.eventId === "string" ? body.eventId : ""
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) return NextResponse.json({ error: "Unknown call" }, { status: 400 })

  const events = () => supabase.from("outreach_events") as any
  const { data } = await events()
    .select(
      "id, lead_id, occurred_at, transcript, ai_summary, agents ( user_id ), leads ( sms_consent_at, do_not_call, brokers ( company_name, contact_name, state, mc_status ) )",
    )
    .eq("id", eventId)
    .eq("channel", "call")
    .maybeSingle()
  const call = data as CallRow | null
  if (!call) return NextResponse.json({ error: "Unknown call", reason: "this call was not found." }, { status: 404 })

  // Right after a call the transcript comes along, because its own save may still be running.
  const sent = typeof body.transcript === "string" ? body.transcript.trim() : ""
  const transcript = (sent || call.transcript?.trim() || "").slice(0, 30_000)
  if (!transcript) return NextResponse.json({ error: "No transcript", reason: "this call has no transcript." }, { status: 400 })
  if (!checkRateLimit(`audit:${eventId}`, { max: 20, gapMs: 3_000 })) {
    return NextResponse.json({ error: "Busy", reason: "this call is already being audited." }, { status: 429 })
  }

  const today = usDay(new Date())
  const broker = call.leads?.brokers
  const [kb, campaign, useClaude] = await Promise.all([
    loadKnowledge(supabase, transcript),
    loadCampaign(supabase, call.lead_id),
    canUseClaudeLocal(request, user.id),
  ])
  try {
    const { value, provider, note } = await runAudit({
      knowledge: campaign ? "" : kb.text,
      campaign,
      call: {
        today: today.text,
        callDate: usDay(new Date(call.occurred_at)).text,
        company: broker?.company_name ?? null,
        contact: broker?.contact_name ?? null,
        state: broker?.state ?? null,
        authority: broker?.mc_status ?? null,
        transcript,
      },
      today: today.date,
      mayText: !!call.leads?.sms_consent_at,
      doNotCall: call.leads?.do_not_call === true,
      useClaude,
    })

    // Saved here, so it is kept even if the browser has moved on to the next call.
    // Its table is admin-only in the database too (row-level security).
    const { data: savedRows, error } = await (supabase.from("call_audits") as any)
      .upsert({ event_id: eventId, audit: value.audit, audited_at: new Date().toISOString() }, { onConflict: "event_id" })
      .select("event_id")
    // Agents see ai_summary on their leads, so only the admin's own calls get one.
    if (!call.ai_summary && call.agents?.user_id === user.id) {
      await events().update({ ai_summary: value.summary }).eq("id", eventId)
    }
    const saveError = /call_audits/.test(error?.message ?? "")
      ? "Not saved: call audits are not set up in the database."
      : error || !savedRows?.length
        ? "The audit could not be saved."
        : null
    return NextResponse.json({ ...value, provider, note, saveError })
  } catch (err) {
    return NextResponse.json({ error: "Audit unavailable", reason: failureText(err) }, { status: 502 })
  }
}
