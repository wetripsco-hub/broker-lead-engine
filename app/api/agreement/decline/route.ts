import { NextRequest, NextResponse } from "next/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { clientIp, hitRateLimit, TOO_MANY, type RateRule } from "@/lib/rate-limit"
import { DECLINE_MAX, INVITE_TOKEN_RE } from "@/lib/agreement/recruit"

// Public: a candidate who opened their invite link says why they are not signing.
// Only someone holding the personal link can write, and only these fields.

const LIMIT: RateRule = { bucket: "agreement-decline", max: 5, windowSeconds: 60 * 60 }
const BAD_LINK = "This link is not valid. Please reply to our email instead."

export async function POST(req: NextRequest) {
  const ip = clientIp(req.headers)
  if (!(await hitRateLimit(LIMIT, ip))) {
    return NextResponse.json({ error: TOO_MANY }, { status: 429, headers: { "Retry-After": "3600" } })
  }
  let body: { invite?: unknown; reason?: unknown }
  try {
    body = (await req.json()) ?? {}
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 })
  }
  const invite = typeof body.invite === "string" ? body.invite : ""
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, DECLINE_MAX) : ""
  if (!INVITE_TOKEN_RE.test(invite)) return NextResponse.json({ error: BAD_LINK }, { status: 400 })
  if (reason.length < 3) return NextResponse.json({ error: "Please write a short reason." }, { status: 400 })

  const { data, error } = await (createAdminClient().from("recruits") as any)
    .update({ agreement_declined_at: new Date().toISOString(), agreement_decline_reason: reason, unread: true })
    .eq("agreement_token", invite)
    .select("id")
  if (error) {
    console.error("[agreement-decline]", error)
    return NextResponse.json({ error: "Could not send right now. Please reply to our email instead." }, { status: 500 })
  }
  if (!data || data.length === 0) return NextResponse.json({ error: BAD_LINK }, { status: 404 })
  return NextResponse.json({ ok: true })
}
