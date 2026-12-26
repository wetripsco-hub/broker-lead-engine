import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { answerLive, liveUserPrompt } from "@/lib/copilot/live-answer"
import { liveCallData } from "@/lib/copilot/live-call"
import { isLocalApp } from "@/lib/copilot/local-app"
import { remember } from "@/lib/copilot/remember"
import { checkRateLimit } from "@/lib/copilot/server"
import type { Turn } from "@/lib/copilot/types"

const MAX_TURNS = 12
const MAX_TURN_CHARS = 600
const KEEP_MS = 5 * 60_000

// The next line for the admin's live screen, streamed as one JSON event per line.
// Agents keep /api/copilot/suggest.
export async function POST(request: Request) {
  const supabase = await createClient()
  // On the admin's own computer the login token's signature is checked here instead of over the
  // network, and the admin role is asked again every 5 minutes instead of for every sentence.
  const local = isLocalApp(request.headers)
  const userId = local
    ? (await supabase.auth.getClaims()).data?.claims.sub
    : (await supabase.auth.getUser()).data.user?.id
  if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const isAdmin = await remember(`admin:${userId}`, local ? KEEP_MS : 0, () => isAdminInDb(createAdminClient(), userId))
  if (!isAdmin) return NextResponse.json({ error: "Not found" }, { status: 404 })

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
  if (!checkRateLimit(`live:${userId}:${body.callId ?? body.leadId}`, { max: 200, gapMs: 200 })) {
    return NextResponse.json({ error: "Busy", reason: "too many requests on this call." }, { status: 429 })
  }

  const said = turns.filter((t) => t.speaker === "broker").map((t) => t.text).join(" ")
  const data = await liveCallData(supabase, userId, body.leadId, local ? null : said)
  if (!data) return NextResponse.json({ error: "Lead not found" }, { status: 404 })

  const useClaude = await canUseClaudeLocal(request, userId, async () => isAdmin)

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
