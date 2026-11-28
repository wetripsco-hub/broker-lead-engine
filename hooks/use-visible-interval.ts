"use client"

import { useEffect, useRef } from "react"

// setInterval that only runs while the tab is visible. A hidden tab polls
// nothing (each poll is a server render on Vercel), and coming back runs the
// callback once right away so the page is fresh. Pass null to stop polling.
export function useVisibleInterval(callback: () => void, ms: number | null) {
  const saved = useRef(callback)

  useEffect(() => {
    saved.current = callback
  })

  useEffect(() => {
    if (ms === null) return
    let id: ReturnType<typeof setInterval> | null = null
    const start = () => {
      if (id === null) id = setInterval(() => saved.current(), ms)
    }
    const stop = () => {
      if (id !== null) clearInterval(id)
      id = null
    }
    const onChange = () => {
      if (document.visibilityState === "visible") {
        saved.current()
        start()
      } else {
        stop()
      }
    }
    if (document.visibilityState === "visible") start()
    document.addEventListener("visibilitychange", onChange)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", onChange)
    }
  }, [ms])
}
