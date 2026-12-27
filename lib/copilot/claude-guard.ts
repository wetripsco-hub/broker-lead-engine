// Who may use the Claude subscription login on this computer: only the admin, and
// only in the app running locally. Everyone else, and the Vercel site, stays on Gemini.
import { createAdminClient } from "@/lib/supabase/admin"
import type { createClient } from "@/lib/supabase/server"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { isLocalApp } from "./local-app"
import { remember } from "./remember"

const KEEP_MS = 5 * 60_000

/**
 * Who is asking, for the routes that answer while someone waits on a call. On the admin's own computer
 * the login token's signature is checked here instead of over the network, and the admin role is
 * asked again every 5 minutes instead of for every sentence.
 */
export async function callUser(request: Request, supabase: Awaited<ReturnType<typeof createClient>>) {
  const local = isLocalApp(request.headers)
  const userId = local
    ? (await supabase.auth.getClaims()).data?.claims.sub
    : (await supabase.auth.getUser()).data.user?.id
  if (!userId) return null
  const isAdmin = await remember(`admin:${userId}`, local ? KEEP_MS : 0, () => isAdminInDb(createAdminClient(), userId))
  return { userId, isAdmin, local }
}

/** Checked on the server for every request. All conditions must hold. */
export async function canUseClaudeLocal(
  request: Request,
  userId: string,
  isAdmin: (userId: string) => Promise<boolean> = (id) => isAdminInDb(createAdminClient(), id),
): Promise<boolean> {
  return isLocalApp(request.headers) && (await isAdmin(userId))
}
