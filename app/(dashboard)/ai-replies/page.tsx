import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { loadSettings } from "@/lib/auto-email"
import { ownWords } from "@/lib/auto-email/texts"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { AiReplies, type AiReply, type Stopped } from "./ai-replies-client"

export const dynamic = "force-dynamic"

const SELECT = `
  id, lead_id, kind, status, label, summary, draft, note, updated_at,
  leads ( brokers ( company_name, contact_name ) ),
  source:outreach_events!email_ai_replies_source_event_id_fkey ( message_body, from_email, to_email, occurred_at )
`

/** Admin only: what the AI wrote to brokers who answered, and what waits for an OK. */
export default async function AiRepliesPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  const admin = createAdminClient()
  if (!(await isAdminInDb(admin, user.id))) redirect("/leads")

  const table = () => (admin.from("email_ai_replies") as any).select(SELECT).order("updated_at", { ascending: false })
  const [settings, waiting, done, stopped] = await Promise.all([
    loadSettings(),
    table().in("status", ["draft", "failed"]).limit(100),
    table().in("status", ["sent", "skipped"]).limit(30),
    (admin.from("email_opt_outs") as any).select("email, reason, created_at").order("created_at", { ascending: false }).limit(100),
  ])
  const error = waiting.error ?? done.error ?? stopped.error

  const toReply = (r: any): AiReply => ({
    id: r.id,
    leadId: r.lead_id,
    kind: r.kind,
    status: r.status,
    label: r.label,
    summary: r.summary,
    draft: r.draft,
    note: r.note,
    at: r.updated_at,
    company: r.leads?.brokers?.company_name ?? "Unknown company",
    contact: r.leads?.brokers?.contact_name ?? null,
    // For an extra email the source is our own last email, so there is nothing of theirs to show.
    theirWords: r.kind === "reply" ? ownWords(r.source?.message_body ?? "").slice(0, 4000) : null,
    address: (r.kind === "reply" ? r.source?.from_email : r.source?.to_email) ?? "",
  })

  return (
    <div className="mx-auto max-w-3xl p-3 sm:p-6">
      <AiReplies
        mode={settings.enabled ? settings.replies.mode : "off"}
        waiting={(waiting.data ?? []).map(toReply)}
        done={(done.data ?? []).map(toReply)}
        stopped={(stopped.data ?? []) as Stopped[]}
        notReady={Boolean(error)}
      />
    </div>
  )
}
