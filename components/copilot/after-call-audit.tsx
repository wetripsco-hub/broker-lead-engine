"use client"

import { AuditView } from "@/components/calls/audit-view"
import type { AuditState } from "@/lib/copilot/use-audit"
import { Notice } from "./copilot-panel"

/** Shown in the live panel once the call is over. A practice call has nothing to save. */
export function AfterCallAudit({ state, onRetry, practice = false }: { state: AuditState; onRetry: () => void; practice?: boolean }) {
  if (state.kind === "none") return null
  return (
    <section aria-label="Call audit" aria-live="polite" className="shrink-0 space-y-3">
      <h3 className="text-sm font-semibold">Call audit</h3>
      {state.kind === "loading" && (
        <p className="text-sm text-muted-foreground">
          <span className="animate-pulse">Reading the call…</span> This takes about 10 to 20 seconds.{!practice && " You can save the call without waiting."}
        </p>
      )}
      {state.kind === "failed" && (
        <div className="space-y-2">
          <Notice tone="error">No audit: {state.reason}{!practice && " You can still save the call."}</Notice>
          <button type="button" onClick={onRetry} className="rounded-md border px-2.5 py-1.5 text-xs font-medium hover:bg-muted">
            Try again
          </button>
        </div>
      )}
      {state.kind === "done" && (
        <>
          <AuditView audit={state.audit} caller="You" />
          {state.note && <Notice>Answered by Gemini: {state.note}</Notice>}
          {state.saveError && <Notice tone="error">{state.saveError}</Notice>}
        </>
      )}
    </section>
  )
}
