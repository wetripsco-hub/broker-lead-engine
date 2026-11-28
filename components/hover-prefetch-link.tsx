"use client"

import Link from "next/link"
import { useState, type ComponentProps } from "react"

// A Link that prefetches only on hover, focus or touch. Plain Links prefetch
// as soon as they scroll into view, and every lead page is a dynamic server
// render, so a list of leads would render dozens of pages nobody opens.
export function HoverPrefetchLink({
  onMouseEnter,
  onFocus,
  onTouchStart,
  ...props
}: Omit<ComponentProps<typeof Link>, "prefetch">) {
  const [warm, setWarm] = useState(false)
  return (
    <Link
      {...props}
      prefetch={warm ? null : false}
      onMouseEnter={(e) => {
        setWarm(true)
        onMouseEnter?.(e)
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
