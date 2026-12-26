import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { loadKnowledge } from "@/lib/copilot/kb"
import { answerLive, liveUserPrompt } from "@/lib/copilot/live-answer"
import { checkRateLimit, getCopilotContext } from "@/lib/copilot/server"
import type { Turn } from "@/lib/copilot/types"

const MAX_TURNS = 12
const MAX_TURN_CHARS = 600

// The next line for the admin's live screen, streamed as one JSON event per line.
// Agents keep /api/copilot/suggest.
export async function POST(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!(await isAdminInDb(createAdminClient(), user.id))) return NextResponse.json({ error: "Not found" }, { status: 404 })

  let body: { leadId?: string; callId?: string; turns?: Turn[]; urdu?: boolean }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const turns = (Array.isArray(body.turns) ? body.turns : [])
    .filter((t) => (t?.speaker === "broker" || t?.speaker === "agent") && typeof t.text === "string" && t.text.trim())
    .slice(-MAX_TURNS)
    .map((t) => ({ speaker: t.speaker, text: t.text.trim().slice(0, MAX_TURN_CHARS) }))
  if (!body.leadId || !turns.some((t) => t.speaker === "broker")) {
    return NextResponse.json({ error: "Nothing to answer" }, { status: 400 })
  }

  const ctx = await getCopilotContext(supabase, user.id, body.leadId)
  if (!ctx) return NextResponse.json({ error: "Lead not found" }, { status: 404 })
  if (!checkRateLimit(`live:${user.id}:${body.callId ?? body.leadId}`, { max: 200, gapMs: 200 })) {
    return NextResponse.json({ error: "Busy", reason: "too many requests on this call." }, { status: 429 })
  }

  const [kb, useClaude] = await Promise.all([
    loadKnowledge(supabase, turns.filter((t) => t.speaker === "broker").map((t) => t.text).join(" ")),
    canUseClaudeLocal(request, user.id),
  ])

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true
      await answerLive({
        knowledge: kb.text,
        user: liveUserPrompt(ctx, turns, body.urdu === true),
        useClaude,
        emit: (e) => {
          if (!open) return
          try {
            controller.enqueue(encoder.encode(`${JSON.stringify(e)}\n`))
          } catch {
            open = false // the browser dropped this answer
          }
        },
      })
      try {
        controller.close()
      } catch {
        /* already closed by the browser */
      }
    },
  })
  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store, no-transform" },
  })
}
