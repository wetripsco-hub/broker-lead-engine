import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { callUser } from "@/lib/copilot/claude-guard"
import { claudeJson, warmClaude } from "@/lib/copilot/claude-local"
import { liveCallData } from "@/lib/copilot/live-call"
import { failureText, generateJson } from "@/lib/copilot/llm"
import { customerSystemPrompt, customerUserPrompt, greeting, parseCustomer } from "@/lib/copilot/practice-customer"
import { isMood } from "@/lib/copilot/practice-moods"
import { checkRateLimit, cleanTurns } from "@/lib/copilot/server"
import { speak } from "@/lib/copilot/voice"

/** Quick and natural enough for one spoken sentence, measured on this computer: 1.2 to 1.3 s. */
const CUSTOMER = { model: "claude-sonnet-5-6", effort: "low", think: false } as const

// The other person on a practice call, as sound. Admin only: Claude plays them in the
// app on the admin's computer, Gemini everywhere else.
export async function POST(request: Request) {
  const supabase = await createClient()
  const user = await callUser(request, supabase)
  if (!user?.isAdmin) return NextResponse.json({ error: "Not found" }, { status: 404 })

  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const { leadId, callId, mood } = body
  const situation = Number.isInteger(body.situation) ? Math.abs(body.situation as number) : 0
  if (typeof leadId !== "string" || typeof callId !== "string" || !isMood(mood)) {
    return NextResponse.json({ error: "Bad request", reason: "the practice call was not set up right." }, { status: 400 })
  }
  if (!checkRateLimit(`practice:${user.userId}:${callId}`, { max: 80, gapMs: 200 })) {
    return NextResponse.json({ error: "Busy", reason: "this practice call has become too long. Start a new one." }, { status: 429 })
  }
  const data = await liveCallData(supabase, user.userId, leadId, null)
  if (!data) return NextResponse.json({ error: "Lead not found", reason: "the demo lead was not found." }, { status: 404 })

  const turns = cleanTurns(body.turns, 24)
  const ask = { system: customerSystemPrompt(data.ctx.lead, data.campaign, mood, situation), ...CUSTOMER }
  try {
    let line = { say: greeting(situation, data.ctx.lead.contactName), hangUp: false }
    if (turns.some((t) => t.speaker === "agent")) {
      const question = customerUserPrompt(turns)
      const gemini = async () => parseCustomer(await generateJson({ system: ask.system, user: question, reliable: true, timeoutMs: 12_000 }))
      line = user.local
        ? (await claudeJson({ ...ask, user: question, kind: "customer", timeoutMs: 12_000 }, parseCustomer, gemini)).value
        : await gemini()
    } else if (user.local) {
      // They picked up: get Claude ready for their first real answer.
      void warmClaude(ask, "customer").catch(() => {})
    }
    return new Response(await speak(line.say, situation), {
      headers: { "Content-Type": "application/octet-stream", "Cache-Control": "no-store", ...(line.hangUp ? { "x-hang-up": "1" } : {}) },
    })
  } catch (err) {
    return NextResponse.json({ error: "No customer", reason: failureText(err) }, { status: 502 })
  }
}
