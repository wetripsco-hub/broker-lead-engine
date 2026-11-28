"use client"

import Link from "next/link"
import { useEffect, useRef, useState, type ComponentProps } from "react"

// Mouse must rest this long before prefetching, so sweeping across a list
// doesn't prefetch every row it passes.
const HOVER_DELAY_MS = 200

// A Link that prefetches only on intent: a resting mouse, keyboard focus or a
// touch. Plain Links prefetch as soon as they scroll into view, and these
// pages are dynamic server renders, so a list would render dozens of pages
// nobody opens.
export function HoverPrefetchLink({
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onTouchStart,
  ...props
}: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [warm, setWarm] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cancel = () => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }
  useEffect(() => cancel, [])

  return (
    <Link
      {...props}
      prefetch={warm ? null : false}
      onMouseEnter={(e) => {
        cancel()
        timer.current = setTimeout(() => setWarm(true), HOVER_DELAY_MS)
        onMouseEnter?.(e)
      }}
      onMouseLeave={(e) => {
        cancel()
        onMouseLeave?.(e)
      }}
      onFocus={(e) => {
        setWarm(true)
        onFocus?.(e)
      }}
      onTouchStart={(e) => {
        setWarm(true)
        onTouchStart?.(e)
      }}
    />
  )
}
