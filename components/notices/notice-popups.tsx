"use client"

import { useEffect, useRef, useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Megaphone } from "lucide-react"
import { Button } from "@/components/ui/button"
import { acknowledgeNotice } from "@/app/(dashboard)/notices/actions"

export interface PopupNotice {
  id: string
  title: string
  message: string
  /** "Your calling is switched off until …", when the notice also stops calls. */
  blockLine: string | null
}

/**
 * One popup at a time, on every page, until the agent clicks "I have read this".
 * It can't be dismissed with Escape or by clicking outside: the click is recorded for the admin.
 */
export function NoticePopups({ popups }: { popups: PopupNotice[] }) {
  const router = useRouter()
  const [done, setDone] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const button = useRef<HTMLButtonElement>(null)

  const current = popups.find((p) => !done.includes(p.id))

  useEffect(() => {
    if (current) button.current?.focus()
  }, [current])

  if (!current) return null

  function confirm() {
    const id = current!.id
    setError(null)
    startTransition(async () => {
      const r = await acknowledgeNotice(id)
      if (r.error) setError(r.error)
      else {
        setDone((d) => [...d, id])
        router.refresh()
      }
    })
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="notice-title"
      aria-describedby="notice-message"
      // Keep keyboard focus on the button: the page behind is not usable until this is read.
      onKeyDown={(e) => {
        if (e.key === "Tab") {
          e.preventDefault()
          button.current?.focus()
        }
      }}
    >
      <div className="animate-in-rise flex max-h-[90vh] w-full max-w-md flex-col overflow-hidden rounded-xl border bg-card shadow-xl">
        <div className="flex items-center gap-2 border-b bg-amber-100 px-5 py-3 text-amber-950 dark:bg-amber-950/60 dark:text-amber-100">
          <Megaphone className="size-4 shrink-0" aria-hidden />
          <h2 id="notice-title" className="text-sm font-semibold">
            {current.title}
          </h2>
        </div>
        <div className="space-y-3 overflow-y-auto px-5 py-4">
          <p id="notice-message" className="whitespace-pre-wrap text-sm leading-relaxed">
            {current.message}
          </p>
          {current.blockLine && (
            <p className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm font-medium text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
              {current.blockLine}
            </p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
        <div className="flex items-center justify-between gap-3 border-t px-5 py-3">
          <span className="text-[11px] text-muted-foreground">From the admin{popups.length > 1 ? ` · ${popups.length - done.length} left` : ""}</span>
          <Button ref={button} onClick={confirm} disabled={pending}>
            {pending ? "Saving…" : "I have read this"}
          </Button>
        </div>
      </div>
    </div>
  )
}
