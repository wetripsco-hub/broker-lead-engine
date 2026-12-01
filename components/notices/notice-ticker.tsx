"use client"

import { TriangleAlert, Megaphone } from "lucide-react"
import type { TickerItem } from "@/lib/notices"

/**
 * Scrolling banner across the top of every page for an agent. Red when calls are switched off,
 * amber otherwise. Hover or focus pauses it; with reduced motion it stays still and wraps.
 * Screen readers get one plain copy of the text.
 */
export function NoticeTicker({ items }: { items: TickerItem[] }) {
  if (items.length === 0) return null
  const blocked = items.some((i) => i.tone === "block")
  const text = items.map((i) => i.text).join("   •   ")
  // Reading speed: roughly 14 characters a second, never faster than 25 s per loop.
  const duration = Math.max(25, Math.round(text.length / 14))

  const tone = blocked
    ? "border-red-300 bg-red-100 text-red-950 dark:border-red-900 dark:bg-red-950/60 dark:text-red-100"
    : "border-amber-300 bg-amber-100 text-amber-950 dark:border-amber-900 dark:bg-amber-950/60 dark:text-amber-100"
  const Icon = blocked ? TriangleAlert : Megaphone

  return (
    <div role="region" aria-label="Notice from admin" className={`ticker flex w-full max-w-full min-w-0 items-center overflow-hidden gap-2 border-b px-3 py-1.5 text-sm font-medium ${tone}`}>
      <Icon className="size-4 shrink-0" aria-hidden />
      <p className="sr-only">{text}</p>
      <div className="min-w-0 flex-1 overflow-hidden" aria-hidden>
        <div className="ticker-track" style={{ ["--ticker-duration" as string]: `${duration}s` }}>
          <span className="whitespace-pre pr-16">{text}</span>
          <span className="ticker-dup whitespace-pre pr-16">{text}</span>
        </div>
      </div>
    </div>
  )
}
