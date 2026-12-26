// Who may use the Claude subscription login on this computer: only the admin, and
// only in the app running locally. Everyone else, and the Vercel site, stays on Gemini.
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"

export function isLocalHost(host: string | null): boolean {
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host ?? "")
}

/** Checked on the server for every request. All conditions must hold. */
export async function canUseClaudeLocal(
  request: Request,
  userId: string,
  isAdmin: (userId: string) => Promise<boolean> = (id) => isAdminInDb(createAdminClient(), id),
): Promise<boolean> {
  if (process.env.COPILOT_CLAUDE_LOCAL !== "1" || process.env.VERCEL) return false
  if (!isLocalHost(request.headers.get("host"))) return false
  // Set by a proxy or tunnel in front of the app; Next's own server sets it to the same host.
  const forwarded = request.headers.get("x-forwarded-host")
  if (forwarded !== null && !isLocalHost(forwarded)) return false
  return isAdmin(userId)
}
