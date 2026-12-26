import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { failureText, generateJson, LlmError } from "@/lib/copilot/llm"
import { claudeJson, claudeLiveModel } from "@/lib/copilot/claude-local"
import { canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { suggestSystemPrompt } from "@/lib/copilot/suggest-prompt"
import { loadKnowledge } from "@/lib/copilot/kb"
import { checkRateLimit, getCopilotContext } from "@/lib/copilot/server"
import { NOT_IN_MANUAL_REPLY, type Suggestion, type Turn } from "@/lib/copilot/types"

const MAX_TURNS = 10
const MAX_TURN_CHARS = 600

function clean(s: unknown, max = 400): string {
  return typeof s === "string" ? s.trim().slice(0, max) : ""
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  let body: { leadId?: string; callId?: string; turns?: Turn[] }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const turns = (Array.isArray(body.turns) ? body.turns : [])
    .filter((t) => (t?.speaker === "broker" || t?.speaker === "agent") && clean(t.text))
    .slice(-MAX_TURNS)
    .map((t) => ({ speaker: t.speaker, text: clean(t.text, MAX_TURN_CHARS) }))
  if (!body.leadId || turns.length === 0 || turns[turns.length - 1].speaker !== "broker") {
    return NextResponse.json({ error: "Nothing to suggest on" }, { status: 400 })
  }

  const ctx = await getCopilotContext(supabase, user.id, body.leadId)
  if (!ctx) return NextResponse.json({ error: "Lead not found" }, { status: 404 })

  // The improved AI path and visible failure reasons are for the admin only.
  const isAdmin = await isAdminInDb(createAdminClient(), user.id)

  // Same 429 shape as a provider rate limit, so the panel treats both as "busy".
  if (!checkRateLimit(`${user.id}:${body.callId ?? body.leadId}`)) {
    return NextResponse.json({ busy: true }, { status: 429 })
  }

  try {
    const kb = await loadKnowledge(supabase, turns.filter((t) => t.speaker === "broker").map((t) => t.text).join(" "))
    const user_ = [
      `LEAD: ${ctx.lead.companyName}${ctx.lead.contactName ? `, contact ${ctx.lead.contactName}` : ""}${
        ctx.lead.state ? `, ${ctx.lead.state}` : ""
      }${ctx.lead.mcStatus ? `, MC status: ${ctx.lead.mcStatus}` : ""}`,
      `AGENT NAME: ${ctx.agentName}`,
      "",
      "CONVERSATION SO FAR (oldest first):",
      ...turns.map((t) => `${t.speaker === "broker" ? "BROKER" : "AGENT"}: ${t.text}`),
      "",
      "Suggest what the agent should say next, in response to the broker's last message.",
    ].join("\n")

    const system = suggestSystemPrompt(kb.text, kb.empty)
    const existing = () =>
      generateJson<Partial<Suggestion>>({ system, user: user_, reliable: isAdmin, timeoutMs: 12_000 })
    const claude = isAdmin && (await canUseClaudeLocal(request, user.id))
      ? await claudeJson({ system, user: user_, model: claudeLiveModel(), kind: "live", timeoutMs: 10_000 }, existing)
      : null
    const raw = claude ? claude.value : await existing()

    const replies = (Array.isArray(raw.replies) ? raw.replies : []).map((r) => clean(r)).filter(Boolean).slice(0, 3)
    if (replies.length === 0) throw new LlmError("Malformed suggestion", 502, "bad_answer")
    const notInManual = raw.not_in_manual === true
    if (notInManual && replies[0] !== NOT_IN_MANUAL_REPLY) replies.unshift(NOT_IN_MANUAL_REPLY)

    const suggestion: Suggestion = {
      intent: clean(raw.intent, 60),
      summary: clean(raw.summary, 200),
      replies: replies.slice(0, 3),
      next_question: clean(raw.next_question, 200),
      not_in_manual: notInManual,
      ...(claude ? { provider: claude.provider, claude_note: claude.error ? failureText(claude.error) : undefined } : {}),
    }
    return NextResponse.json(suggestion)
  } catch (err) {
    const reason = isAdmin ? failureText(err) : undefined
    if (err instanceof LlmError && err.rateLimited) {
      return NextResponse.json({ busy: true, reason }, { status: 429 })
    }
    return NextResponse.json({ error: "Copilot unavailable", reason }, { status: 502 })
  }
}
