import { NextResponse, type NextRequest } from "next/server"
import { updateSession } from "@/lib/supabase/middleware"
import { isLocalApp } from "@/lib/copilot/local-app"
import { apiRuleFor, clientIp, hitRateLimit } from "@/lib/rate-limit"

export async function middleware(request: NextRequest) {
  // The admin's live copilot on their own computer: the route checks the login itself, and these two
  // trips to the database would come before every line. The website never takes this path.
  if (["/api/copilot/live", "/api/copilot/practice"].includes(request.nextUrl.pathname) && isLocalApp(request.headers)) return NextResponse.next()

  // Per-IP rate limit on /api/* (provider webhooks and email tracking excepted).
  const rule = apiRuleFor(request.nextUrl.pathname)
  if (rule && !(await hitRateLimit(rule, clientIp(request.headers)))) {
    return NextResponse.json(
      { error: "Too many requests. Please slow down and try again shortly." },
      { status: 429, headers: { "Retry-After": String(rule.windowSeconds) } },
    )
  }
  return await updateSession(request)
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|pdf|mp4)$).*)",
  ],
}
