"use client"

import { useCallback, useState } from "react"
import type { AuditResult, CallAudit } from "./audit"

export type AuditAnswer = AuditResult & { provider: "claude" | "gemini"; note: string | null; saveError: string | null }

export type AuditState =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "failed"; reason: string }
  | { kind: "done"; audit: CallAudit; note: string | null; saveError: string | null }

/** Asks the server for an audit of one call. Never throws: a failure is a state with a short reason. */
export function useAudit(initial: CallAudit | null = null) {
  const [state, setState] = useState<AuditState>(initial ? { kind: "done", audit: initial, note: null, saveError: null } : { kind: "none" })

  const run = useCallback(async (eventId: string, transcript?: string): Promise<AuditAnswer | null> => {
    setState({ kind: "loading" })
    try {
      const res = await fetch("/api/copilot/audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ eventId, transcript }),
      })
      const body = (await res.json().catch(() => null)) as (AuditAnswer & { reason?: string }) | null
      if (!res.ok || !body?.audit) {
        setState({ kind: "failed", reason: body?.reason ?? `the app's server answered with an error (${res.status}).` })
        return null
      }
      setState({ kind: "done", audit: body.audit, note: body.note, saveError: body.saveError })
      return body
    } catch {
      setState({ kind: "failed", reason: "the app's server could not be reached." })
      return null
    }
  }, [])

  return { state, run }
}
