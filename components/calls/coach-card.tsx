"use client"

import { useState } from "react"
import { Target } from "lucide-react"
import type { AuditCheck, Coaching } from "@/lib/copilot/audit"
import { Button } from "@/components/ui/button"
import { CHECK_LABEL } from "./audit-view"

type Answer = Coaching & { note: string | null; calls: number; missed: Array<{ check: AuditCheck; missed: number; of: number }> }
type State = { kind: "idle" } | { kind: "loading" } | { kind: "failed"; reason: string } | { kind: "done"; answer: Answer }

/** "What should I fix next?": one habit from the admin's own latest audits. */
export function CoachCard() {
  const [state, setState] = useState<State>({ kind: "idle" })

  async function ask() {
    setState({ kind: "loading" })
    try {
      const res = await fetch("/api/copilot/coach", { method: "POST" })
      const body = (await res.json().catch(() => null)) as (Answer & { reason?: string }) | null
      if (res.ok && body?.habit) setState({ kind: "done", answer: body })
      else setState({ kind: "failed", reason: body?.reason ?? `the app's server answered with an error (${res.status}).` })
    } catch {
      setState({ kind: "failed", reason: "the app's server could not be reached." })
    }
  }

  const a = state.kind === "done" ? state.answer : null
  return (
    <section aria-label="What should I fix next?" className="rounded-lg border bg-card px-4 py-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">One habit to work on, from your own last 15 audited conversations.</p>
        <Button size="sm" variant="outline" className="gap-2" onClick={ask} disabled={state.kind === "loading"}>
          <Target className="size-3.5" />
          {state.kind === "loading" ? "Reading your audits…" : "What should I fix next?"}
        </Button>
      </div>
      <div aria-live="polite">
        {state.kind === "failed" && <p className="mt-2 text-sm text-destructive">No answer: {state.reason}</p>}
        {a && (
          <div className="mt-3 space-y-3 border-t pt-3 text-sm">
            <div>
              <p className="text-base font-semibold leading-snug">{a.habit}</p>
              {a.cost && <p className="mt-0.5 text-muted-foreground">{a.cost}</p>}
            </div>
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">Proof</h3>
                <ul className="mt-1 list-disc space-y-1 pl-4">
                  {a.proof.map((p, i) => <li key={i}>{p}</li>)}
                </ul>
              </div>
              <div>
                <h3 className="text-xs font-medium text-muted-foreground">Practise aloud</h3>
                <ol className="mt-1 list-decimal space-y-1 pl-4 font-medium">
                  {a.practice.map((p, i) => <li key={i}>{p}</li>)}
                </ol>
              </div>
            </div>
            <p className="text-xs text-muted-foreground">
              Based on {a.calls} {a.calls === 1 ? "conversation" : "conversations"}
              {a.calls < 5 ? ", which is too few to be sure" : ""}. Missed:{" "}
              {a.missed.filter((m) => m.of > 0).map((m) => `${CHECK_LABEL[m.check]} ${m.missed} of ${m.of}`).join(" · ") || "nothing could be counted"}.
            </p>
            {a.note && <p className="text-xs text-muted-foreground">Answered by Gemini: {a.note}</p>}
          </div>
        )}
      </div>
    </section>
  )
}
