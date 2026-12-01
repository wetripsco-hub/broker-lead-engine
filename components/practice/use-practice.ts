"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { advance, flatten, paceStats, splitSpoken, startState, summarize, tokenizeScript, type MatchState } from "@/lib/practice/match"
import { dbToMeter, levelsFromFrames, liveMicHint, rateMic, rmsToDb, type LiveMicHint, type MicRating } from "@/lib/mic/check"
import { recordPractice, type PracticeResult } from "@/app/(dashboard)/practice/actions"

/** Stay quiet this long first: that is the room noise the mic rating compares your voice to. */
const QUIET_MS = 1500
// Same Deepgram settings as the call co-pilot, but without number/punctuation formatting
// (the script is matched word by word).
const LISTEN_URL = "wss://api.deepgram.com/v1/listen?model=nova-3&language=en-US&interim_results=true&smart_format=false&endpointing=1200"
const FINALIZE_WAIT_MS = 1000
const END_GRACE_MS = 700

export type PracticePhase = "idle" | "starting" | "quiet" | "reading" | "finishing" | "done"

export interface PracticeOutcome {
  accuracy: number
  read: number
  total: number
  skipped: number
  wpm: number | null
  longPauses: number
  mic: { rating: MicRating; message: string } | null
  /** What the server saved and scored (the official result). */
  saved: PracticeResult | null
}

interface Resources {
  phase: PracticePhase
  stream: MediaStream | null
  ctx: AudioContext | null
  raf: number
  ws: WebSocket | null
  recorder: MediaRecorder | null
  committed: MatchState
  transcript: string
  quiet: number[]
  speech: number[]
  clipped: number
  readStart: number
  recent: number[]
  timers: Array<ReturnType<typeof setTimeout>>
  closing: boolean
  lastUi: number
  lastHint: number
}

function percentile(values: number[], p: number): number {
  if (!values.length) return 0
  const s = [...values].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor(s.length * p))]
}

export function usePractice(itemId: string, lines: string[], deviceId: string | null) {
  const tokens = useMemo(() => flatten(tokenizeScript(lines)), [lines])
  const [phase, setPhase] = useState<PracticePhase>("idle")
  const [view, setView] = useState<MatchState>(() => startState(tokens))
  const [levelDb, setLevelDb] = useState(-120)
  const [hint, setHint] = useState<{ hint: LiveMicHint; message: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<PracticeOutcome | null>(null)

  const res = useRef<Resources>({
    phase: "idle",
    stream: null,
    ctx: null,
    raf: 0,
    ws: null,
    recorder: null,
    committed: startState(tokens),
    transcript: "",
    quiet: [],
    speech: [],
    clipped: 0,
    readStart: 0,
    recent: [],
    timers: [],
    closing: false,
    lastUi: 0,
    lastHint: 0,
  })

  const setPhaseBoth = useCallback((p: PracticePhase) => {
    res.current.phase = p
    setPhase(p)
  }, [])

  /** Stops the microphone, the audio meter and the speech connection. Safe to call twice. */
  const teardown = useCallback(() => {
    const r = res.current
    r.closing = true
    cancelAnimationFrame(r.raf)
    r.timers.forEach(clearTimeout)
    r.timers = []
    if (r.recorder && r.recorder.state !== "inactive") {
      try {
        r.recorder.stop()
      } catch {}
    }
    r.recorder = null
    if (r.ws) {
      try {
        if (r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ type: "CloseStream" }))
        r.ws.close()
      } catch {}
    }
    r.ws = null
    r.stream?.getTracks().forEach((t) => t.stop())
    r.stream = null
    r.ctx?.close().catch(() => {})
    r.ctx = null
    setLevelDb(-120)
  }, [])

  const reset = useCallback(() => {
    teardown()
    const fresh = startState(tokens)
    res.current.committed = fresh
    res.current.transcript = ""
    setView(fresh)
    setOutcome(null)
    setError(null)
    setHint(null)
    setPhaseBoth("idle")
  }, [teardown, tokens, setPhaseBoth])

  // A different script part: start clean. Leaving the page: release the microphone.
  useEffect(() => {
    reset()
    return () => teardown()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId])

  const finish = useCallback(async () => {
    const r = res.current
    if (r.phase !== "reading" && r.phase !== "quiet") return
    const wasReading = r.phase === "reading"
    setPhaseBoth("finishing")
    r.timers.forEach(clearTimeout)
    r.timers = []

    if (wasReading) {
      // Let the last spoken words come back from speech recognition.
      if (r.recorder && r.recorder.state !== "inactive") r.recorder.stop()
      if (r.ws && r.ws.readyState === WebSocket.OPEN) r.ws.send(JSON.stringify({ type: "Finalize" }))
      await new Promise((ok) => setTimeout(ok, FINALIZE_WAIT_MS))
    }
    const committed = r.committed
    const durationSec = wasReading ? (performance.now() - r.readStart) / 1000 : 0
    const transcript = r.transcript.trim()
    const levels = levelsFromFrames(r.quiet, r.speech, r.clipped)
    teardown()
    setView(committed)

    const sum = summarize(committed)
    const pace = paceStats(committed)
    if (!transcript) {
      setError("We did not hear any words. Check that the right microphone is selected and not muted, then try again.")
      setPhaseBoth("idle")
      return
    }
    const mic = r.speech.length >= 10 ? rateMic(levels) : null
    const saved = await recordPractice({ itemId, transcript, durationSec, wpm: pace.wpm, longPauses: pace.longPauses, mic: r.speech.length >= 10 ? levels : null }).catch(
      (): PracticeResult => ({ error: "Could not save this try. Check your internet and try again." }),
    )
    setOutcome({ accuracy: sum.accuracy, read: sum.read, total: sum.total, skipped: sum.skipped, wpm: pace.wpm, longPauses: pace.longPauses, mic, saved })
    setPhaseBoth("done")
  }, [itemId, setPhaseBoth, teardown])

  const start = useCallback(async () => {
    const r = res.current
    if (r.phase !== "idle" && r.phase !== "done") return
    teardown()
    r.closing = false
    const fresh = startState(tokens)
    r.committed = fresh
    r.transcript = ""
    r.quiet = []
    r.speech = []
    r.clipped = 0
    r.recent = []
    setView(fresh)
    setOutcome(null)
    setError(null)
    setPhaseBoth("starting")

    // 1. Microphone (default constraints on purpose: this is what a phone call captures).
    let stream: MediaStream
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { deviceId: { exact: deviceId } } : true })
    } catch (e) {
      setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "Microphone is blocked. Click the lock icon in the address bar, allow the microphone, and try again."
          : "No microphone found. Plug in your headset, select it in the list, and try again.",
      )
      setPhaseBoth("idle")
      return
    }
    r.stream = stream

    // 2. Level meter.
    const ctx = new AudioContext()
    r.ctx = ctx
    const analyser = ctx.createAnalyser()
    analyser.fftSize = 1024
    ctx.createMediaStreamSource(stream).connect(analyser)
    const buf = new Float32Array(analyser.fftSize)
    const tick = () => {
      analyser.getFloatTimeDomainData(buf)
      let sum = 0
      let peak = 0
      for (const v of buf) {
        sum += v * v
        peak = Math.max(peak, Math.abs(v))
      }
      const rms = Math.sqrt(sum / buf.length)
      r.recent.push(rms)
      if (r.recent.length > 180) r.recent.shift()
      if (r.phase === "quiet") r.quiet.push(rms)
      else if (r.phase === "reading") {
        r.speech.push(rms)
        if (peak >= 0.99) r.clipped++
      }
      const now = performance.now()
      if (now - r.lastUi > 80) {
        r.lastUi = now
        setLevelDb(rmsToDb(rms))
      }
      if (now - r.lastHint > 300 && r.phase === "reading") {
        r.lastHint = now
        setHint(liveMicHint(rmsToDb(percentile(r.recent, 0.8))))
      }
      r.raf = requestAnimationFrame(tick)
    }
    tick()

    // 3. Speech recognition (short-lived token from our server; the real key never reaches the browser).
    let token: string
    try {
      const resp = await fetch("/api/copilot/token", { method: "POST" })
      if (!resp.ok) {
        const j = (await resp.json().catch(() => ({}))) as { error?: string }
        throw new Error(resp.status === 503 ? "Speech recognition is not set up yet. Tell the admin." : (j.error ?? "Could not start speech recognition."))
      }
      token = ((await resp.json()) as { token: string }).token
    } catch (e) {
      teardown()
      setError(e instanceof Error ? e.message : "Could not start speech recognition.")
      setPhaseBoth("idle")
      return
    }
    if (r.closing) return

    const ws = new WebSocket(LISTEN_URL, ["bearer", token])
    r.ws = ws
    const failed = (msg: string) => {
      if (r.closing) return
      teardown()
      setError(msg)
      setPhaseBoth("idle")
    }
    ws.onopen = () => {
      if (r.closing) return
      const mime = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : undefined
      const recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined)
      r.recorder = recorder
      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0 && ws.readyState === WebSocket.OPEN) ws.send(ev.data)
      }
      recorder.start(250)
      // 4. Stay quiet for a moment, then read.
      setPhaseBoth("quiet")
      r.timers.push(
        setTimeout(() => {
          r.readStart = performance.now()
          setPhaseBoth("reading")
        }, QUIET_MS),
      )
    }
    ws.onmessage = (ev) => {
      if (r.phase !== "reading" && r.phase !== "finishing") return
      try {
        const msg = JSON.parse(ev.data as string)
        if (msg.type !== "Results") return
        const text: string = (msg.channel?.alternatives?.[0]?.transcript ?? "").trim()
        if (!text) return
        const words = splitSpoken(text)
        const at = performance.now()
        if (msg.is_final) {
          r.committed = advance(r.committed, words, at)
          r.transcript += ` ${text}`
          setView(r.committed)
          // Reached the end of the script: finish by itself after a short pause.
          if (r.phase === "reading" && r.committed.pos >= r.committed.tokens.length) r.timers.push(setTimeout(() => void finish(), END_GRACE_MS))
        } else {
          setView(advance(r.committed, words, at))
        }
      } catch {
        /* ignore non-JSON frames */
      }
    }
    ws.onerror = () => failed("Could not connect to speech recognition. Check your internet and try again.")
    ws.onclose = () => {
      if (r.closing) return
      if (r.phase === "reading" || r.phase === "quiet") failed("The connection to speech recognition dropped. Please try again.")
      else if (r.phase === "starting") failed("Could not connect to speech recognition. Check your internet and try again.")
    }
  }, [deviceId, finish, setPhaseBoth, teardown, tokens])

  return { phase, view, levelDb, meter: dbToMeter(levelDb), hint, error, outcome, start, finish, reset }
}
