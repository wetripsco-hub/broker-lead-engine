"use client"

import { useState } from "react"
import { Check, Copy, Minus, X } from "lucide-react"
import { AUDIT_CHECKS, type AuditCheck, type AuditKind, type CallAudit } from "@/lib/copilot/audit"
import { DISPOSITION_LABEL } from "@/lib/call-dispositions"

export const CHECK_LABEL: Record<AuditCheck, string> = {
  recorded_line: "Said the line is recorded",
  clear_opener: "Clear opener",
  asked_question: "Asked about their business",
  let_them_talk: "Let them talk",
  asked_for_demo_with_time: "Asked for a demo with a time",
}

const KIND_LABEL: Record<AuditKind, string> = {
  conversation: "Conversation",
  voicemail: "Voicemail",
  phone_menu: "Phone menu",
  wrong_person: "Wrong person",
}

const scoreStyle = (n: number) =>
  n >= 7
    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300"
    : n >= 4
      ? "bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
      : "bg-red-100 text-red-800 dark:bg-red-950/50 dark:text-red-300"

/** One call's audit. `caller` is "You" on the admin's own calls, otherwise the agent's name. */
export function AuditView({ audit, caller, showOutcome = false }: { audit: CallAudit; caller: string; showOutcome?: boolean }) {
  const judged = AUDIT_CHECKS.filter((c) => audit.checks[c] !== null)
  return (
    <div className="space-y-3 text-sm">
      <div className="flex items-start gap-3">
        <span
          className={`shrink-0 rounded-md px-2 py-1 text-sm font-semibold tabular-nums ${audit.score === null ? "bg-muted text-muted-foreground" : scoreStyle(audit.score)}`}
        >
          {audit.score === null ? KIND_LABEL[audit.kind] : `${audit.score}/10`}
        </span>
        <p className="pt-0.5 font-medium leading-snug">{audit.headline}</p>
      </div>

      {audit.kind === "conversation" && audit.score === null && (
        <p className="text-xs text-muted-foreground">No score: the caller&apos;s side is missing from this transcript.</p>
      )}

      {judged.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
          {AUDIT_CHECKS.map((c) => {
            const v = audit.checks[c]
            const Icon = v === null ? Minus : v ? Check : X
            return (
              <li key={c} className={`flex items-center gap-1 ${v === false ? "text-destructive" : v ? "" : "text-muted-foreground"}`}>
                <Icon className={`size-3.5 ${v ? "text-emerald-600 dark:text-emerald-400" : ""}`} aria-hidden />
                <span className="sr-only">{v === null ? "Not clear:" : v ? "Yes:" : "No:"}</span>
                {CHECK_LABEL[c]}
              </li>
            )
          })}
        </ul>
      )}

      {audit.moments.length > 0 && (
        <ol className="space-y-2">
          {audit.moments.map((m, i) => (
            <li key={i} className="space-y-1 rounded-lg border bg-muted/20 p-3">
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">Broker:</span> {m.broker}
              </p>
              <p className="text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{caller}:</span> {m.me || "(no answer)"}
              </p>
              <p className="pt-0.5 text-base font-medium leading-snug">
                <span className="text-xs font-medium text-blue-700 dark:text-blue-300">Next time say: </span>
                {m.better}
              </p>
              {m.why && <p className="text-xs text-muted-foreground">{m.why}</p>}
            </li>
          ))}
        </ol>
      )}

      {showOutcome && audit.suggested_outcome && (
        <p className="text-xs">
          <span className="font-medium">Sounds like:</span> {DISPOSITION_LABEL[audit.suggested_outcome]}
        </p>
      )}
      {audit.next_action && (
        <p>
          <span className="font-medium">Next step:</span> {audit.next_action}
        </p>
      )}
      {audit.follow_up_text && <FollowUpText text={audit.follow_up_text} />}
    </div>
  )
}

function FollowUpText({ text }: { text: string }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null)
  return (
    <div className="rounded-lg border p-3">
      <div className="mb-1 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Text message to send (nothing is sent by itself)</span>
        <button
          type="button"
          onClick={() => navigator.clipboard.writeText(text).then(() => setCopied("yes"), () => setCopied("failed"))}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground"
        >
          <Copy className="size-3" aria-hidden /> {copied === "yes" ? "Copied" : copied === "failed" ? "Copy failed" : "Copy"}
        </button>
      </div>
      <p>{text}</p>
    </div>
  )
}
