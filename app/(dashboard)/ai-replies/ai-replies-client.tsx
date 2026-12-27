"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { Send } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { ReplyMode } from "@/lib/auto-email"
import { timeAgo } from "@/lib/presence"
import type { Label } from "@/lib/auto-email/reply-writer"
import { allowAgain, rewriteDraft, sendDraft, skipDraft, stopBroker } from "./actions"

export interface AiReply {
  id: string
  leadId: string
  kind: "reply" | "nudge"
  status: "draft" | "failed" | "sent" | "skipped"
  label: Label | null
  summary: string | null
  draft: string | null
  note: string | null
  at: string
  company: string
  contact: string | null
  theirWords: string | null
  address: string
}
export interface Stopped {
  email: string
  reason: string | null
  created_at: string
}

const LABEL_TEXT: Record<Label, string> = {
  interested: "Interested",
  question: "Has a question",
  not_now: "Later",
  person: "Needs you",
  stop: "Said no",
  auto_reply: "Automatic answer",
}
const MODE_TEXT: Record<ReplyMode, string> = {
  off: "The AI salesperson is off. Brokers who write back get no answer from it.",
  draft: "The AI writes the answers. Nothing goes out until you press Send.",
  send: "The AI answers by itself. The emails below wait because they need you.",
}
const when = (iso: string) => timeAgo(iso, new Date())

export function AiReplies({ mode, waiting, done, stopped, notReady }: { mode: ReplyMode; waiting: AiReply[]; done: AiReply[]; stopped: Stopped[]; notReady: boolean }) {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">AI email replies</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          {MODE_TEXT[mode]}{" "}
          <Link href="/settings/auto-email" className="underline underline-offset-2">
            Change this
          </Link>
        </p>
      </div>
      {notReady ? (
        <p role="alert" className="rounded-lg border bg-card p-5 text-sm">
          This page is not ready yet: its part of the database has not been set up.
        </p>
      ) : (
        <>
          <section aria-labelledby="waiting" className="space-y-3">
            <h2 id="waiting" className="text-sm font-medium">Waiting for you ({waiting.length})</h2>
            {waiting.length === 0 && <p className="text-sm text-muted-foreground">Nothing is waiting.</p>}
            {waiting.map((r) => (
              <Waiting key={`${r.id}-${r.at}`} reply={r} />
            ))}
          </section>
          <section aria-labelledby="done" className="space-y-2">
            <h2 id="done" className="text-sm font-medium">Done</h2>
            {done.length === 0 && <p className="text-sm text-muted-foreground">No answers yet.</p>}
            {done.map((r) => (
              <details key={r.id} className="rounded-lg border bg-card px-4 py-3 text-sm">
                <summary className="cursor-pointer">
                  <span className="font-medium">{r.company}</span>{" "}
                  <span className="text-muted-foreground" suppressHydrationWarning>
                    · {r.status === "sent" ? "Answered" : "Not answered"}, {r.label ? LABEL_TEXT[r.label].toLowerCase() : "no label"} · {when(r.at)}
                  </span>
                </summary>
                <div className="mt-3 space-y-3">
                  <Words reply={r} />
                  {r.draft && <p className="whitespace-pre-wrap">{r.draft}</p>}
                  {r.note && <p className="text-xs text-muted-foreground">{r.note}</p>}
                </div>
              </details>
            ))}
          </section>
          {stopped.length > 0 && <StoppedList stopped={stopped} />}
        </>
      )}
    </div>
  )
}

function Words({ reply }: { reply: AiReply }) {
  return (
    <>
      {reply.summary && <p>{reply.summary}</p>}
      {reply.theirWords && (
        <blockquote className="max-h-48 overflow-y-auto border-l-2 pl-3 text-muted-foreground whitespace-pre-wrap [overflow-wrap:anywhere]">{reply.theirWords}</blockquote>
      )}
    </>
  )
}

function Waiting({ reply }: { reply: AiReply }) {
  const [text, setText] = useState(reply.draft ?? "")
  const [wish, setWish] = useState("")
  const [pending, startTransition] = useTransition()
  const run = (job: () => Promise<{ error?: string; draft?: string }>, ok: string) =>
    startTransition(async () => {
      const r = await job()
      if (r.error) return void toast.error(r.error)
      if (r.draft) setText(r.draft)
      toast.success(ok)
    })
  const field = "w-full rounded-md border bg-background px-3 py-2 text-sm"

  return (
    <article className="space-y-3 rounded-lg border bg-card p-5 text-sm" aria-label={reply.company}>
      <div className="flex flex-wrap items-center gap-2">
        <Link href={`/leads/${reply.leadId}`} className="font-medium underline-offset-2 hover:underline">{reply.company}</Link>
        {reply.label && <Badge variant={reply.label === "person" ? "default" : "secondary"}>{LABEL_TEXT[reply.label]}</Badge>}
        {reply.kind === "nudge" && <Badge variant="outline">No answer to our last email</Badge>}
        <span className="ml-auto text-xs text-muted-foreground" suppressHydrationWarning>{when(reply.at)}</span>
      </div>
      <Words reply={reply} />
      {reply.note && <p className="text-amber-800 dark:text-amber-300">{reply.note}</p>}
      <div className="space-y-1.5">
        <label htmlFor={`text-${reply.id}`} className="text-xs text-muted-foreground">Email to {reply.address}. The signature and company address are added for you.</label>
        <textarea id={`text-${reply.id}`} className={`${field} min-h-44`} value={text} onChange={(e) => setText(e.target.value)} disabled={pending} />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => run(() => sendDraft(reply.id, text), "Sent")} disabled={pending || !text.trim()}>
          <Send className="size-4" aria-hidden /> Send
        </Button>
        <Button variant="outline" onClick={() => run(() => skipDraft(reply.id), "Skipped")} disabled={pending}>Do not answer</Button>
        <Button variant="ghost" onClick={() => run(() => stopBroker(reply.id), "They get no more automatic email")} disabled={pending}>Stop emails to them</Button>
      </div>
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-center"
        onSubmit={(e) => {
          e.preventDefault()
          run(() => rewriteDraft(reply.id, wish), "Written again")
        }}
      >
        <input className={field} value={wish} onChange={(e) => setWish(e.target.value)} placeholder="What should be different? For example: shorter, offer a call" aria-label="What should be different?" disabled={pending} />
        <Button type="submit" variant="outline" disabled={pending}>{pending ? "Working…" : "Write it again"}</Button>
      </form>
    </article>
  )
}

function StoppedList({ stopped }: { stopped: Stopped[] }) {
  const [pending, startTransition] = useTransition()
  return (
    <details className="rounded-lg border bg-card px-4 py-3 text-sm">
      <summary className="cursor-pointer font-medium">No more automatic email ({stopped.length})</summary>
      <ul className="mt-3 divide-y">
        {stopped.map((s) => (
          <li key={s.email} className="flex flex-wrap items-center gap-2 py-2">
            <span className="[overflow-wrap:anywhere]">{s.email}</span>
            <span className="text-xs text-muted-foreground">{s.reason}</span>
            <Button
              size="sm"
              variant="ghost"
              className="ml-auto"
              disabled={pending}
              onClick={() =>
                startTransition(async () => {
                  const r = await allowAgain(s.email)
                  if (r.error) toast.error(r.error)
                  else toast.success("They can get email again")
                })
              }
            >
              Allow again
            </Button>
          </li>
        ))}
      </ul>
    </details>
  )
}
