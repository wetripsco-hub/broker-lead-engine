import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { usDay } from "@/lib/copilot/audit"
import { runAudit } from "@/lib/copilot/audit-run"
import { callUser } from "@/lib/copilot/claude-guard"
import { liveCallData } from "@/lib/copilot/live-call"
import { failureText } from "@/lib/copilot/llm"
import { checkRateLimit } from "@/lib/copilot/server"

export const maxDuration = 60

// The audit of a practice call. Only shown, never saved: practice must not count as a real call.
export async function POST(request: Request) {
  const supabase = await createClient()
  const user = await callUser(request, supabase)
  if (!user?.isAdmin) return NextResponse.json({ error: "Not found" }, { status: 404 })

  const { leadId, transcript } = (await request.json().catch(() => ({}))) as { leadId?: unknown; transcript?: unknown }
  const said = typeof transcript === "string" ? transcript.trim().slice(0, 30_000) : ""
  const data = typeof leadId === "string" && said ? await liveCallData(supabase, user.userId, leadId, user.local ? null : said) : null
  if (!data) return NextResponse.json({ error: "Nothing to audit", reason: "there is nothing to read." }, { status: 400 })
  if (!checkRateLimit(`practice-audit:${user.userId}`, { max: 1000, gapMs: 3_000 })) {
    return NextResponse.json({ error: "Busy", reason: "this call is already being audited." }, { status: 429 })
  }

  const today = usDay(new Date())
  const { companyName, contactName, state, mcStatus } = data.ctx.lead
  try {
    const { value, provider, note } = await runAudit({
      knowledge: data.knowledge,
      campaign: data.campaign,
      call: { today: today.text, callDate: today.text, company: companyName, contact: contactName, state, authority: mcStatus, transcript: said },
      today: today.date,
      mayText: false,
      doNotCall: false,
      useClaude: user.local,
    })
    return NextResponse.json({ ...value, provider, note, saveError: null })
  } catch (err) {
    return NextResponse.json({ error: "Audit unavailable", reason: failureText(err) }, { status: 502 })
  }
}
