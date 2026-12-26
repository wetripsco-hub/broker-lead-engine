"use client"

import { ClipboardCheck } from "lucide-react"
import type { CallAudit as Audit } from "@/lib/copilot/audit"
import { useAudit } from "@/lib/copilot/use-audit"
import { AuditView } from "./audit-view"

/** Call Reviews: a call's audit, or the button that makes one. */
export function CallAudit({ eventId, initial, caller }: { eventId: string; initial: Audit | null; caller: string }) {
  const { state, run } = useAudit(initial)
  const button = (label: string) => (
    <button
      type="button"
      onClick={() => void run(eventId)}
      className="flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium transition-colors hover:bg-muted"
    >
      <ClipboardCheck className="size-3.5" aria-hidden /> {label}
    </button>
  )

  if (state.kind === "none") return button("Audit this call")
  if (state.kind === "loading") return <p role="status" className="animate-pulse text-xs text-muted-foreground">Auditing this call… about 10 to 20 seconds.</p>
  if (state.kind === "failed") {
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-destructive">
        No audit: {state.reason} {button("Try again")}
      </div>
    )
  }
  return (
    // A saved audit starts closed; one just made is open.
    <details open={state.audit !== initial} className="rounded-lg border bg-background">
      <summary className="cursor-pointer select-none px-3 py-2 text-xs">
        <span className="font-medium">Audit{state.audit.score === null ? "" : ` ${state.audit.score}/10`}:</span>{" "}
        <span className="text-muted-foreground">{state.audit.headline}</span>
      </summary>
      <div className="space-y-3 border-t p-3">
        <AuditView audit={state.audit} caller={caller} showOutcome />
        {state.note && <p className="text-xs text-muted-foreground">Answered by Gemini: {state.note}</p>}
        {state.saveError && <p className="text-xs text-destructive">{state.saveError}</p>}
        {button("Audit again")}
      </div>
    </details>
  )
}
