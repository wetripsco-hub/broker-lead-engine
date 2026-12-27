import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { callUser, canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { answerLive, liveUserPrompt } from "@/lib/copilot/live-answer"
import { liveCallData } from "@/lib/copilot/live-call"
import { checkRateLimit, cleanTurns } from "@/lib/copilot/server"

// The next line for the admin's live screen, streamed as one JSON event per line.
// Agents keep /api/copilot/suggest.
export async function POST(request: Request) {
  const supabase = await createClient()
  const user = await callUser(request, supabase)
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  if (!user.isAdmin) return NextResponse.json({ error: "Not found" }, { status: 404 })
  const { userId, local } = user

  let body: { leadId?: string; callId?: string; turns?: unknown; urdu?: boolean }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 })
  }
  const turns = cleanTurns(body.turns, 12)
  if (!body.leadId || !turns.some((t) => t.speaker === "broker")) {
    return NextResponse.json({ error: "Nothing to answer" }, { status: 400 })
  }
  if (!checkRateLimit(`live:${userId}:${body.callId ?? body.leadId}`, { max: 200, gapMs: 200 })) {
    return NextResponse.json({ error: "Busy", reason: "too many requests on this call." }, { status: 429 })
  }

  const said = turns.filter((t) => t.speaker === "broker").map((t) => t.text).join(" ")
  const data = await liveCallData(supabase, userId, body.leadId, local ? null : said)
  if (!data) return NextResponse.json({ error: "Lead not found" }, { status: 404 })

  const useClaude = await canUseClaudeLocal(request, userId, async () => user.isAdmin)

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true
      await answerLive({
        knowledge: data.knowledge,
        campaign: data.campaign,
        user: liveUserPrompt(data.ctx, turns, body.urdu === true),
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
