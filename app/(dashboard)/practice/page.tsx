import { redirect } from "next/navigation"
import Link from "next/link"
import { createClient } from "@/lib/supabase/server"
import { ScriptPractice, type ItemProgress } from "@/components/practice/script-practice"
import { practiceSections, sectionItemIds } from "@/lib/practice/units"
import { PASS_ACCURACY } from "@/lib/practice/match"
import { noticeBlock, type NoticeRow } from "@/lib/notices"
import { blockContext } from "@/lib/notices-server"
import { formatPkt } from "@/lib/presence"

export const metadata = { title: "Script practice" }

export default async function PracticePage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  if (user.app_metadata?.role === "admin") {
    return (
      <div className="mx-auto max-w-2xl p-3 sm:p-6">
        <h1 className="text-2xl font-semibold tracking-tight">Script practice</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          This page is for agents: they read the script out loud and the words light up as they say them. You see each agent&apos;s results on the{" "}
          <Link href="/agents" className="underline underline-offset-2">
            Agents
          </Link>{" "}
          page, and you can assign training from Notice.
        </p>
      </div>
    )
  }

  const { data: agent } = await (supabase.from("agents") as any).select("id, name").eq("user_id", user.id).maybeSingle()
  if (!agent) redirect("/dashboard")

  // Own results only (RLS). Best score and a pass flag per script part.
  const [{ data: attemptsRaw }, { data: noticesRaw }] = await Promise.all([
    (supabase.from("practice_attempts") as any).select("item_id, accuracy, passed").eq("agent_id", agent.id).limit(5000),
    (supabase.from("agent_notices") as any)
      .select("*")
      .eq("agent_id", agent.id)
      .eq("block_calls", true)
      .eq("block_until_training", true)
      .is("ended_at", null)
      .is("block_lifted_at", null),
  ])
  const progress: Record<string, ItemProgress> = {}
  for (const a of (attemptsRaw ?? []) as Array<{ item_id: string; accuracy: number | string; passed: boolean }>) {
    const cur = progress[a.item_id] ?? { best: 0, passed: false, tries: 0 }
    progress[a.item_id] = { best: Math.max(cur.best, Number(a.accuracy)), passed: cur.passed || a.passed, tries: cur.tries + 1 }
  }

  // Training the admin asked for: which parts, and what is still missing.
  const notices = (noticesRaw ?? []) as NoticeRow[]
  const requiredSections = [...new Set(notices.flatMap((n) => n.required_sections ?? []))]
  const ctx = notices.length ? await blockContext(supabase as any, agent.id, notices) : null
  const trainingMessage = ctx ? notices.map((n) => noticeBlock(n, ctx, formatPkt)).find((b) => b.blocked)?.message ?? null : null

  const groups = practiceSections(agent.name as string | null)
  const known = new Set(Object.values(sectionItemIds()).flat())
  for (const id of Object.keys(progress)) if (!known.has(id)) delete progress[id]

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-3 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Script practice</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Learn the script, don&apos;t read it flat. Press Start and read the text out loud: each word lights up as you say it. Pass a part with{" "}
          {Math.round(PASS_ACCURACY * 100)}% or more. We also check your microphone while you read.
        </p>
      </div>

      {trainingMessage && (
        <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          {trainingMessage}{" "}
          {requiredSections.length > 0 && <span className="font-normal">The parts you need are marked &quot;Required&quot;.</span>}
        </p>
      )}

      <ScriptPractice groups={groups} progress={progress} requiredSections={requiredSections} passMark={PASS_ACCURACY} />
    </div>
  )
}
