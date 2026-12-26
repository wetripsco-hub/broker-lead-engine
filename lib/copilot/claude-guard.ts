// Who may use the Claude subscription login on this computer: only the admin, and
// only in the app running locally. Everyone else, and the Vercel site, stays on Gemini.
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { isLocalApp } from "./local-app"

/** Checked on the server for every request. All conditions must hold. */
export async function canUseClaudeLocal(
  request: Request,
  userId: string,
  isAdmin: (userId: string) => Promise<boolean> = (id) => isAdminInDb(createAdminClient(), id),
): Promise<boolean> {
  return isLocalApp(request.headers) && (await isAdmin(userId))
}
