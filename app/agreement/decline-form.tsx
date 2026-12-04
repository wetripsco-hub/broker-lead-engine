"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { DECLINE_MAX } from "@/lib/agreement/recruit"

const FALLBACK = "Could not send. Please reply to our email instead."

/** Shown only on a personal invite link: "I am not signing", with the reason. */
export function DeclineForm({ invite }: { invite: string }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState("")
  const [busy, setBusy] = useState(false)
  const [sent, setSent] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await fetch("/api/agreement/decline", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invite, reason }),
      })
      const j = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(j.error || FALLBACK)
      setSent(true)
    } catch (err) {
      setError(err instanceof Error ? err.message : FALLBACK)
    } finally {
      setBusy(false)
    }
  }

  if (sent) {
    return (
      <p role="status" className="rounded-xl bg-card p-4 text-sm ring-1 ring-foreground/10">
        Thank you. We received your message and will reply by email.
      </p>
    )
  }

  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="self-start text-sm text-muted-foreground underline underline-offset-4 hover:text-foreground print:hidden">
        Not signing, or have a concern? Tell us why
      </button>
    )
  }

  return (
    <form onSubmit={submit} className="space-y-3 rounded-xl bg-card p-5 ring-1 ring-foreground/10 print:hidden">
      <label htmlFor="decline-reason" className="text-sm font-medium">
        Why are you not signing?
      </label>
      <Textarea id="decline-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={DECLINE_MAX} rows={4} className="text-base sm:text-sm" />
      <div className="flex gap-2">
        <Button type="submit" variant="outline" disabled={busy || reason.trim().length < 3}>
          {busy ? "Sending…" : "Send reason"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  )
}
