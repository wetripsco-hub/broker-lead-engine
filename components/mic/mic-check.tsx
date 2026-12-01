"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import { Check, Mic, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { judgeMic, levelsFromFrames, rateMic, type MicVerdict } from "@/lib/mic/check"
import { recordMicCheck } from "@/app/(dashboard)/mic-check/actions"

const QUIET_MS = 2500
const SPEAK_MS = 6000
const SENTENCE = "Hi, this is Load Linkers. We help new freight brokers manage loads, rate confirmations and invoices in one place."

type Phase = "idle" | "quiet" | "speak" | "done" | "denied" | "error"

export function MicCheck() {
  const router = useRouter()
  const [phase, setPhase] = useState<Phase>("idle")
  const [level, setLevel] = useState(0)
  const [verdict, setVerdict] = useState<MicVerdict | null>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const stopRef = useRef<() => void>(() => {})

  useEffect(() => () => stopRef.current(), [])

  async function start() {
    stopRef.current()
    setVerdict(null)
    setSaveError(null)
    setPhase("quiet")
    try {
      // Default constraints on purpose: this is what the phone call will capture.
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      const ctx = new AudioContext()
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 1024
      ctx.createMediaStreamSource(stream).connect(analyser)
      const buf = new Float32Array(analyser.fftSize)

      const quiet: number[] = []
      const speech: number[] = []
      let clipped = 0
      let current: Phase = "quiet"
      let raf = 0
      const begin = performance.now()

      const tick = () => {
        analyser.getFloatTimeDomainData(buf)
        let sum = 0
        let peak = 0
        for (const v of buf) {
          sum += v * v
          peak = Math.max(peak, Math.abs(v))
        }
        const rms = Math.sqrt(sum / buf.length)
        setLevel(Math.min(1, rms * 6))
        const t = performance.now() - begin
        if (t < QUIET_MS) {
          quiet.push(rms)
        } else if (t < QUIET_MS + SPEAK_MS) {
          if (current !== "speak") {
            current = "speak"
            setPhase("speak")
          }
          speech.push(rms)
          if (peak >= 0.99) clipped++
        } else {
          finish()
          return
        }
        raf = requestAnimationFrame(tick)
      }

      const cleanup = () => {
        cancelAnimationFrame(raf)
        stream.getTracks().forEach((t) => t.stop())
        ctx.close().catch(() => {})
        setLevel(0)
      }
      const finish = async () => {
        cleanup()
        stopRef.current = () => {}
        const levels = levelsFromFrames(quiet, speech, clipped)
        const judged = judgeMic(levels)
        // A pass also says how good the microphone is (Good / Okay), with advice when it is only okay.
        const v = judged.pass ? { ...judged, message: rateMic(levels).message } : judged
        setVerdict(v)
        setPhase("done")
        if (v.pass) {
          const r = await recordMicCheck(levels)
          if (r.error) setSaveError(r.error)
          else router.refresh()
        }
      }
      stopRef.current = cleanup
      tick()
    } catch (e) {
      setPhase(e instanceof DOMException && e.name === "NotAllowedError" ? "denied" : "error")
    }
  }

  const busy = phase === "quiet" || phase === "speak"
  return (
    <div className="space-y-4 rounded-lg border bg-card p-4 shadow-sm">
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" onClick={start} disabled={busy}>
          <Mic className="size-4" />
          {busy ? "Testing…" : verdict ? "Test again" : "Start mic test"}
        </Button>
        <div className="h-2 min-w-32 flex-1 overflow-hidden rounded-full bg-muted" aria-hidden>
          <div className="h-full bg-green-600 transition-[width] duration-75" style={{ width: `${Math.round(level * 100)}%` }} />
        </div>
      </div>

      {phase === "quiet" && <p className="text-sm font-medium">Step 1: stay quiet for a moment…</p>}
      {phase === "speak" && (
        <div className="space-y-1">
          <p className="text-sm font-medium">Step 2: read this out loud, as you would on a call:</p>
          <p className="rounded-md bg-muted/50 p-3 text-sm leading-relaxed">“{SENTENCE}”</p>
        </div>
      )}
      {phase === "denied" && <p className="text-sm text-destructive">Microphone is blocked. Click the lock icon in the address bar, allow the microphone, and test again.</p>}
      {phase === "error" && <p className="text-sm text-destructive">No microphone found. Plug in your headset, select it in your computer sound settings, and test again.</p>}

      {phase === "done" && verdict && (
        <p className={`flex items-start gap-1.5 text-sm font-medium ${verdict.pass ? "text-green-700 dark:text-green-400" : "text-destructive"}`}>
          {verdict.pass ? <Check className="mt-0.5 size-4 shrink-0" /> : <X className="mt-0.5 size-4 shrink-0" />}
          <span>
            {verdict.message}
            {verdict.pass && !saveError && " You can call now."}
          </span>
        </p>
      )}
      {saveError && <p className="text-sm text-destructive">Could not save your result: {saveError}</p>}
    </div>
  )
}
