import { NextResponse } from "next/server"
import { createClient } from "@/lib/supabase/server"
import { canUseClaudeLocal } from "@/lib/copilot/claude-guard"
import { claudeLiveModel, closeClaude, SIGN_IN_TEXT, warmClaude, type ClaudeStatus } from "@/lib/copilot/claude-local"
import { loadKnowledge } from "@/lib/copilot/kb"
import { suggestSystemPrompt } from "@/lib/copilot/suggest-prompt"
import type { ClaudePanelStatus } from "@/lib/copilot/types"

// Admin on the local app only. Everyone else gets 404, and the panel ignores it.
async function allowed(request: Request) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  return user && (await canUseClaudeLocal(request, user.id)) ? supabase : null
}

function describe(s: ClaudeStatus): ClaudePanelStatus {
  switch (s.state) {
    case "signed_in":
      return { signedIn: true, text: `Claude: signed in${s.plan ? ` (${s.plan})` : ""}` }
    case "signed_out":
      return { signedIn: false, text: `Claude: not signed in. ${SIGN_IN_TEXT} Gemini answers until then.` }
    case "api_key":
      return { signedIn: false, text: "Claude: signed in with an API key, not your subscription, so it is not used. Gemini answers instead." }
    default:
      return { signedIn: false, text: "Claude did not start. Gemini answers instead." }
  }
}

/** The dialer opened: check the login and start a process for the first question. */
export async function POST(request: Request) {
  const supabase = await allowed(request)
  if (!supabase) return NextResponse.json({ error: "Not found" }, { status: 404 })
  const kb = await loadKnowledge(supabase, "")
  const status = await warmClaude({ system: suggestSystemPrompt(kb.text, kb.empty), model: claudeLiveModel() })
  return NextResponse.json(describe(status))
}

/** The call ended: stop the waiting process and any live answer. */
export async function DELETE(request: Request) {
  if (!(await allowed(request))) return NextResponse.json({ error: "Not found" }, { status: 404 })
  closeClaude("live")
  return NextResponse.json({ ok: true })
}
