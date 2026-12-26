import Link from "next/link"
import { HoverPrefetchLink } from "@/components/hover-prefetch-link"
import { redirect } from "next/navigation"
import { Mic, Star } from "lucide-react"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { Badge } from "@/components/ui/badge"
import { CallRecordingPlayer } from "@/components/calls/call-recording-player"
import { CallRating } from "@/components/calls/call-rating"
import { CallAudit } from "@/components/calls/call-audit"
import { CoachCard } from "@/components/calls/coach-card"
import { cleanAudit, type CallAudit as Audit } from "@/lib/copilot/audit"
import { buildScores, type AgentScore } from "@/lib/calls/rating"
import { fetchAll } from "@/lib/supabase/fetch-all"
import { formatPhoneDisplay } from "@/lib/phone"
import { resolveTimezone } from "@/lib/timezone/broker-time"
import {
  CALLS_PER_PAGE,
  callFiltersQuery,
  callSeconds,
  formatBrokerTime,
  formatCallDuration,
  formatPktTime,
  outcomeLabel,
  parseCallFilters,
  rangeStart,
} from "@/lib/calls/review"
import { CallFiltersBar } from "./calls-filters"

interface CallRow {
  id: string
  occurred_at: string
  status: string
  disposition: string | null
  message_body: string | null
  recording_path: string | null
  recording_seconds: number | null
  transcript: string | null
  ai_summary: string | null
  direct_number: string | null
  lead_id: string | null
  agent_id: string | null
  agents: { name: string } | null
  leads: {
    brokers: { company_name: string | null; mc_number: string | null; state: string | null; phone: string | null } | null
  } | null
}

type RatingInfo = { rating: number; note: string | null }

const STATUS_LABEL: Record<string, string> = { pending: "Pending", answered: "Answered", no_answer: "No answer", failed: "Failed" }

export default async function CallsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  // Server-side gate — the sidebar hides this link for agents, but that
  // alone doesn't stop a direct URL visit.
  if (!(await isAdminInDb(createAdminClient(), user.id))) redirect("/leads")

  const filters = parseCallFilters(await searchParams)
  const from = (filters.page - 1) * CALLS_PER_PAGE

  let query = (supabase.from("outreach_events") as any)
    .select(
      "id, occurred_at, status, disposition, message_body, recording_path, recording_seconds, transcript, ai_summary, direct_number, lead_id, agent_id, agents ( name ), leads ( brokers ( company_name, mc_number, state, phone ) )",
      { count: "exact" },
    )
    .eq("channel", "call")
    .order("occurred_at", { ascending: false })
    .range(from, from + CALLS_PER_PAGE - 1)

  const start = rangeStart(filters.range, new Date())
  if (start) query = query.gte("occurred_at", start.toISOString())
  if (filters.agent) query = query.eq("agent_id", filters.agent)
  if (filters.outcome) query = query.eq("disposition", filters.outcome)
  if (filters.recording) query = query.not("recording_path", "is", null)

  const [{ data: callsRaw, count, error }, { data: agentsRaw }] = await Promise.all([
    query,
    supabase.from("agents").select("id, name").order("name", { ascending: true }),
  ])
  const calls = (callsRaw ?? []) as CallRow[]
  const agents = (agentsRaw ?? []) as Array<{ id: string; name: string }>

  // Admin's private star ratings (empty if the table is not there yet): for this page's calls, and for the score board.
  const pageIds = calls.map((c) => c.id)
  // Audits have their own admin-only table; the page still works if it is missing.
  const [{ data: pageRatingsRaw }, allRatingsRaw, callAgentRows, { data: auditRows }, { data: me }] = await Promise.all([
    pageIds.length
      ? (supabase.from("call_ratings") as any).select("event_id, rating, note").in("event_id", pageIds)
      : Promise.resolve({ data: [] }),
    fetchAll<any>(() => (supabase.from("call_ratings") as any).select("event_id, rating, outreach_events ( agent_id )").order("event_id")).catch(() => []),
    fetchAll<any>(() => (supabase.from("outreach_events") as any).select("id, agent_id").eq("channel", "call").order("id")).catch(() => []),
    pageIds.length ? (supabase.from("call_audits") as any).select("event_id, audit").in("event_id", pageIds) : Promise.resolve({ data: [] }),
    (supabase.from("agents") as any).select("id").eq("user_id", user.id).maybeSingle(),
  ])
  const ratingByCall = new Map<string, RatingInfo>(
    ((pageRatingsRaw ?? []) as Array<{ event_id: string; rating: number; note: string | null }>).map((r) => [r.event_id, { rating: r.rating, note: r.note }]),
  )
  const auditByCall = new Map<string, Audit | null>(
    ((auditRows ?? []) as Array<{ event_id: string; audit: unknown }>).map((r) => [r.event_id, cleanAudit(r.audit)]),
  )
  const myAgentId = (me as { id: string } | null)?.id ?? null
  const callCounts: Record<string, number> = {}
  for (const r of callAgentRows as Array<{ agent_id: string | null }>) if (r.agent_id) callCounts[r.agent_id] = (callCounts[r.agent_id] ?? 0) + 1
  const scores = buildScores(
    agents,
    callCounts,
    (allRatingsRaw as Array<{ rating: number; outreach_events: { agent_id: string | null } | null }>)
      .filter((r) => r.outreach_events?.agent_id)
      .map((r) => ({ agentId: r.outreach_events!.agent_id as string, rating: r.rating })),
  )
  const total = (count as number | null) ?? 0
  const lastPage = Math.max(1, Math.ceil(total / CALLS_PER_PAGE))

  return (
    <div className="p-3 sm:p-6 max-w-6xl mx-auto space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Call Reviews</h1>
        <p className="text-sm text-muted-foreground">
          {total} {total === 1 ? "call" : "calls"}. Listen to the recording, read the transcript, check the outcome.
        </p>
      </div>

      <CoachCard />

      <AgentScoreBoard scores={scores} />

      <CallFiltersBar filters={filters} agents={agents} />

      {error ? (
        <p className="rounded-lg border bg-card py-10 text-center text-sm text-destructive">Could not load calls: {error.message}</p>
      ) : calls.length === 0 ? (
        <p className="rounded-lg border bg-card py-10 text-center text-sm text-muted-foreground">No calls match these filters.</p>
      ) : (
        <ul className="rounded-lg border bg-card shadow-sm divide-y overflow-hidden">
          {calls.map((call) => (
            <CallItem key={call.id} call={call} rating={ratingByCall.get(call.id) ?? null} audit={auditByCall.get(call.id) ?? null} mine={call.agent_id === myAgentId} />
          ))}
        </ul>
      )}

      {lastPage > 1 && (
        <nav className="flex items-center justify-between text-sm" aria-label="Pages">
          {filters.page > 1 ? (
            <Link href={`/calls${callFiltersQuery(filters, { page: filters.page - 1 })}`} className="text-blue-600 hover:underline dark:text-blue-400">
              Newer
            </Link>
          ) : <span />}
          <span className="text-muted-foreground">Page {filters.page} of {lastPage}</span>
          {filters.page < lastPage ? (
            <Link href={`/calls${callFiltersQuery(filters, { page: filters.page + 1 })}`} className="text-blue-600 hover:underline dark:text-blue-400">
              Older
            </Link>
          ) : <span />}
        </nav>
      )}
    </div>
  )
}

function Stars({ value }: { value: number | null }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-label={value === null ? "Not rated" : `${value} out of 5`}>
      {[1, 2, 3, 4, 5].map((n) => (
        <Star key={n} className={`size-3.5 ${value !== null && n <= Math.round(value) ? "fill-amber-400 text-amber-400" : "text-muted-foreground/30"}`} />
      ))}
    </span>
  )
}

const LABEL_STYLE: Record<AgentScore["label"], string> = {
  Good: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300",
  Average: "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300",
  Weak: "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300",
  "Not rated": "bg-muted text-muted-foreground",
}

/** Your private score for each agent: average of the stars you gave their calls, best first. */
function AgentScoreBoard({ scores }: { scores: AgentScore[] }) {
  if (scores.length === 0) return null
  return (
    <details open className="rounded-lg border bg-card shadow-sm">
      <summary className="cursor-pointer select-none px-4 py-2.5 text-sm font-medium">Agent ratings (only you can see these)</summary>
      <ul className="divide-y border-t">
        {scores.map((a) => (
          <li key={a.agentId} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2 text-sm">
            <span className="min-w-0 flex-1 basis-40 truncate font-medium">{a.name}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${LABEL_STYLE[a.label]}`}>{a.label}</span>
            <span className="flex items-center gap-1.5">
              <Stars value={a.average} />
              <span className="w-8 text-xs tabular-nums text-muted-foreground">{a.average === null ? "–" : a.average.toFixed(1)}</span>
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">
              {a.rated} of {a.calls} calls rated
            </span>
          </li>
        ))}
      </ul>
    </details>
  )
}

function CallItem({ call, rating, audit, mine }: { call: CallRow; rating: RatingInfo | null; audit: Audit | null; mine: boolean }) {
  const broker = call.leads?.brokers ?? null
  const tz = resolveTimezone(broker?.state, broker?.phone ?? call.direct_number)

  return (
    <li className="space-y-2 px-4 py-3 text-sm">
      <div className="grid gap-x-4 gap-y-1 md:grid-cols-[11rem_minmax(0,1fr)_8rem_4.5rem_10rem] md:items-start">
        <div>
          <p className="tabular-nums">{formatPktTime(call.occurred_at)}</p>
          {tz && <p className="text-xs text-muted-foreground tabular-nums">Broker: {formatBrokerTime(call.occurred_at, tz.tz)}</p>}
        </div>

        <div className="min-w-0">
          {call.lead_id ? (
            <HoverPrefetchLink href={`/leads/${call.lead_id}`} className="block truncate font-medium hover:underline">
              {broker?.company_name ?? "Unknown broker"}
            </HoverPrefetchLink>
          ) : (
            <p className="truncate font-medium font-mono">{call.direct_number ? formatPhoneDisplay(call.direct_number) : "Unknown number"}</p>
          )}
          {call.lead_id && broker?.mc_number && <p className="text-xs text-muted-foreground">MC {broker.mc_number}</p>}
        </div>

        <div className="min-w-0">
          <p className="truncate text-muted-foreground">{call.agents?.name ?? "Agent"}</p>
          {call.agent_id && (
            <Link
              href={`/agents?notice=${call.agent_id}&about=${encodeURIComponent(`About your call on ${formatPktTime(call.occurred_at)}: `)}`}
              className="text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
              title="Send this agent a notice (ticker or popup), optionally stopping their calls"
            >
              Send notice
            </Link>
          )}
        </div>
        <p className="tabular-nums text-muted-foreground">{formatCallDuration(callSeconds(call))}</p>

        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={call.disposition ? "default" : "secondary"} className="font-normal">{outcomeLabel(call.disposition)}</Badge>
          <span className="text-xs text-muted-foreground">{STATUS_LABEL[call.status] ?? call.status}</span>
        </div>
      </div>

      {call.recording_path ? (
        <CallRecordingPlayer eventId={call.id} showDownload />
      ) : (
        <p className="flex items-center gap-1 text-xs text-muted-foreground/70">
          <Mic className="size-3" />
          No recording
        </p>
      )}

      <CallRating eventId={call.id} initialRating={rating?.rating ?? null} initialNote={rating?.note ?? null} />

      {(call.transcript?.trim() || audit) && <CallAudit eventId={call.id} initial={audit} caller={mine ? "You" : (call.agents?.name ?? "Agent")} />}

      {call.ai_summary && <p className="text-xs text-muted-foreground">{call.ai_summary}</p>}
      {call.transcript && (
        <details className="text-xs">
          <summary className="cursor-pointer select-none text-blue-600 hover:underline dark:text-blue-400">Transcript</summary>
          <pre className="mt-1.5 max-h-64 overflow-y-auto whitespace-pre-wrap rounded-md bg-muted/40 p-2.5 font-sans leading-relaxed text-muted-foreground">
            {call.transcript}
          </pre>
        </details>
      )}
    </li>
  )
}
