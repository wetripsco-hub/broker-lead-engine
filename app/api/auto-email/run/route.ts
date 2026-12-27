import { NextRequest, NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { runAutoEmail } from "@/lib/auto-email"
import { runFollowUps } from "@/lib/auto-email/follow-ups"

export const dynamic = "force-dynamic"
export const maxDuration = 60

/**
 * GET /api/auto-email/run   (Authorization: Bearer <CRON_SECRET>, or an admin session)
 *
 * Schedule on cron-job.org EVERY HOUR (at minute 0). Each call looks at which
 * timezones are at one of the configured local hours (default 9 and 15) and
 * sends that slot's first emails once, then the follow-ups that are due. Calling it more often is harmless.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  const viaCron = !!secret && req.headers.get("authorization") === `Bearer ${secret}`
  if (!viaCron) {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (user?.app_metadata?.role !== "admin") return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const first = await runAutoEmail()
    return NextResponse.json({ ...first, followUps: await runFollowUps() })
  } catch (err) {
    return NextResponse.json({ ok: false, error: err instanceof Error ? err.message : String(err) }, { status: 500 })
  }
}
