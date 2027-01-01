"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Headphones, Phone, PhoneOff } from "lucide-react"
import { AfterCallAudit } from "@/components/copilot/after-call-audit"
import { LivePanel } from "@/components/copilot/live-panel"
import { Button } from "@/components/ui/button"
import { pcmReader, VOICE_RATE } from "@/lib/copilot/pcm"
import { MOODS, SITUATIONS, type Mood } from "@/lib/copilot/practice-moods"
import { callerWords, pauseFor, transcriptTurns } from "@/lib/copilot/practice-turns"
import { useAudit } from "@/lib/copilot/use-audit"

export interface PracticeLead {
  leadId: string
  campaign: string
  company: string
  contactName: string | null
  callbackPhone: string | null
  campaignScript: string | null
}

type Phase = "setup" | "live" | "ended"
type Turn = "ringing" | "customer" | "you" | "thinking"

const TURN_TEXT: Record<Turn, string> = {
  ringing: "Ringing…",
  customer: "The customer is talking. Your microphone is paused.",
  you: "Your turn. Read the line aloud.",
  thinking: "The customer is thinking…",
}
/** They pick up when the transcription is ready, so their first word is not lost, or after this long. */
const RING_MS = 8_000
const PICK_UP_MS = 600
/** Nobody at the desk: do not leave the microphone and the transcription running. */
const SILENCE_MS = 90_000

/** What one call holds open: the microphone, the customer's voice and the question on its way. */
class Line {
  readonly ctx = new AudioContext({ sampleRate: VOICE_RATE })
  readonly remote = this.ctx.createMediaStreamDestination()
  readonly id = `practice-${Date.now()}`
  request: AbortController | null = null
  timer: ReturnType<typeof setTimeout> | undefined
  constructor(readonly mic: MediaStream) {
    // Without this the customer's side carries no sound at all while they are quiet, and the
    // transcription hangs up.
    const silence = this.ctx.createConstantSource()
    silence.offset.value = 0
    silence.connect(this.remote)
    silence.start()
  }

  /** Plays the sound while it is still arriving. Resolves when the last word has been heard. */
  async play(sound: ReadableStream<Uint8Array>) {
    const read = pcmReader()
    const reader = sound.getReader()
    let next = this.ctx.currentTime + 0.12
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      const samples = read(value)
      if (!samples.length || this.ctx.state === "closed") continue
      const buffer = this.ctx.createBuffer(1, samples.length, VOICE_RATE)
      buffer.copyToChannel(samples, 0)
      const source = this.ctx.createBufferSource()
      source.buffer = buffer
      source.connect(this.ctx.destination)
      source.connect(this.remote)
      next = Math.max(next, this.ctx.currentTime)
      source.start(next)
      next += buffer.duration
    }
    await new Promise((r) => setTimeout(r, Math.max(0, next - this.ctx.currentTime) * 1000))
  }

  listen(on: boolean) {
    for (const t of this.mic.getAudioTracks()) t.enabled = on
  }

  close() {
    clearTimeout(this.timer)
    this.request?.abort()
    this.mic.getTracks().forEach((t) => t.stop())
    if (this.ctx.state !== "closed") void this.ctx.close()
  }
}

/** The admin practises a call: the AI is the customer, and the live copilot writes the next line. */
export function PracticeCall({ leads, agentName }: { leads: PracticeLead[]; agentName: string | null }) {
  const [lead, setLead] = useState(leads[0])
  const [choice, setChoice] = useState<Mood | "surprise">("friendly")
  const [phase, setPhase] = useState<Phase>("setup")
  const [turn, setTurnState] = useState<Turn>("ringing")
  const [error, setError] = useState<string | null>(null)
  const [callId, setCallId] = useState("")
  const { state: audit, runPractice } = useAudit()

  const lineRef = useRef<Line | null>(null)
  const turnRef = useRef<Turn>("ringing")
  const transcriptRef = useRef("")
  /** The caller's words that already have an answer, and the last ones we reacted to. */
  const answeredRef = useRef(0)
  const lastRef = useRef("")
  const customerRef = useRef<{ mood: Mood; situation: number }>({ mood: "friendly", situation: 0 })

  const setTurn = (t: Turn) => {
    turnRef.current = t
    setTurnState(t)
  }

  const auditCall = useCallback(() => {
    if (/^Agent:/m.test(transcriptRef.current)) void runPractice(lead.leadId, transcriptRef.current)
  }, [lead, runPractice])

  const hangUp = useCallback(() => {
    if (!lineRef.current) return
    lineRef.current.close()
    lineRef.current = null
    setPhase("ended")
    auditCall()
  }, [auditCall])

  useEffect(() => () => lineRef.current?.close(), [])

  /** The customer answers what has been said so far. Without any words from you they say hello. */
  const customerTurn = useCallback(async () => {
    const line = lineRef.current
    if (!line) return
    clearTimeout(line.timer)
    const request = new AbortController()
    line.request = request
    const turns = transcriptTurns(transcriptRef.current)
    answeredRef.current = callerWords(turns).length
    if (turnRef.current === "you") setTurn("thinking")
    try {
      const res = await fetch("/api/copilot/practice", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ leadId: lead.leadId, callId: line.id, turns: turns.slice(-24), ...customerRef.current }),
        signal: request.signal,
      })
      if (!res.ok || !res.body) {
        const body = (await res.json().catch(() => null)) as { reason?: string } | null
        throw new Error(body?.reason ?? `the app's server answered with an error (${res.status}).`)
      }
      if (request.signal.aborted) return
      line.listen(false)
      setTurn("customer")
      setError(null)
      await line.play(res.body)
      if (lineRef.current !== line) return
      if (res.headers.get("x-hang-up")) return hangUp()
    } catch (err) {
      if (request.signal.aborted || lineRef.current !== line) return
      setError(`The customer could not answer: ${err instanceof Error ? err.message : "unknown error."} Say your line again.`)
    }
    // Your last words may have arrived while the customer was already talking.
    answeredRef.current = callerWords(transcriptTurns(transcriptRef.current)).length
    line.listen(true)
    setTurn("you")
    line.timer = setTimeout(hangUp, SILENCE_MS)
  }, [lead, hangUp])

  const onTranscript = useCallback(
    (text: string) => {
      if (!text) return
      transcriptRef.current = text
      const line = lineRef.current
      if (!line || (turnRef.current !== "you" && turnRef.current !== "thinking")) return
      const turns = transcriptTurns(text)
      const words = callerWords(turns)
      const said = words.join(" ")
      if (words.length <= answeredRef.current || said === lastRef.current) return
      lastRef.current = said
      // You went on talking: the customer waits.
      line.request?.abort()
      setTurn("you")
      clearTimeout(line.timer)
      line.timer = setTimeout(customerTurn, pauseFor(turns))
    },
    [customerTurn],
  )

  const onListening = useCallback(() => {
    const line = lineRef.current
    if (!line || line.request || turnRef.current !== "ringing") return
    clearTimeout(line.timer)
    line.timer = setTimeout(customerTurn, PICK_UP_MS)
  }, [customerTurn])

  const getSources = useCallback(() => ({ remote: lineRef.current?.remote.stream ?? null, local: lineRef.current?.mic ?? null }), [])

  async function start() {
    setError(null)
    let mic: MediaStream
    try {
      mic = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch (e) {
      return setError(
        e instanceof DOMException && e.name === "NotAllowedError"
          ? "The microphone is blocked. Click the lock icon in the address bar, allow the microphone, and try again."
          : "No microphone found. Plug in your headset and try again.",
      )
    }
    const line = new Line(mic)
    lineRef.current = line
    transcriptRef.current = ""
    answeredRef.current = 0
    lastRef.current = ""
    const moods = Object.keys(MOODS) as Mood[]
    customerRef.current = {
      mood: choice === "surprise" ? moods[Math.floor(Math.random() * moods.length)] : choice,
      situation: Math.floor(Math.random() * SITUATIONS),
    }
    line.listen(false)
    setCallId(line.id)
    setTurn("ringing")
    setPhase("live")
    line.timer = setTimeout(customerTurn, RING_MS)
  }

  if (phase === "setup") {
    return (
      <div className="max-w-xl space-y-6">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">What do you sell on this call?</legend>
          <div className="flex flex-wrap gap-2">
            {leads.map((l) => (
              <Choice key={l.leadId} name="company" checked={lead.leadId === l.leadId} onChange={() => setLead(l)} label={l.campaign} hint={`You call ${l.contactName ?? l.company}`} />
            ))}
          </div>
        </fieldset>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Who picks up?</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {(Object.keys(MOODS) as Mood[]).map((m) => (
              <Choice key={m} name="mood" checked={choice === m} onChange={() => setChoice(m)} label={MOODS[m].label} hint={MOODS[m].hint} />
            ))}
            <Choice name="mood" checked={choice === "surprise"} onChange={() => setChoice("surprise")} label="Surprise me" hint="You find out on the call" />
          </div>
        </fieldset>
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Headphones className="size-4 shrink-0" aria-hidden /> Wear a headset, so your microphone does not hear the customer.
        </p>
        <Button size="lg" onClick={start}>
          <Phone className="size-4" aria-hidden /> Start practice call
        </Button>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
      </div>
    )
  }

  return (
    <div className="flex flex-col items-start gap-5 lg:flex-row">
      <section aria-label="Practice call" className="w-full max-w-sm space-y-4 rounded-2xl border bg-card p-5 lg:w-72">
        <div>
          <p className="text-lg font-semibold">{lead.contactName ?? lead.company}</p>
          <p className="text-sm text-muted-foreground">{lead.company}</p>
        </div>
        <p aria-live="polite" className={`text-sm ${phase === "live" && turn === "you" ? "font-medium text-blue-700 dark:text-blue-300" : "text-muted-foreground"}`}>
          {phase === "live" ? TURN_TEXT[turn] : "The call has ended. It is not saved and does not count in your reports."}
        </p>
        {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
        {phase === "live" ? (
          <Button variant="destructive" onClick={hangUp} className="w-full">
            <PhoneOff className="size-4" aria-hidden /> End call
          </Button>
        ) : (
          <div className="space-y-2">
            <Button onClick={start} className="w-full">
              <Phone className="size-4" aria-hidden /> Call again
            </Button>
            <Button variant="outline" onClick={() => setPhase("setup")} className="w-full">
              Change the customer
            </Button>
          </div>
        )}
      </section>
      <LivePanel
        key={callId}
        leadId={lead.leadId}
        initialOn
        callId={callId}
        callLive={phase === "live"}
        callEnded={phase === "ended"}
        digitKeysFree
        contactName={lead.contactName}
        agentName={agentName}
        callbackPhone={lead.callbackPhone}
        campaignScript={lead.campaignScript}
        getSources={getSources}
        onTranscript={onTranscript}
        onListening={onListening}
        afterCall={<AfterCallAudit state={audit} onRetry={auditCall} practice />}
      />
    </div>
  )
}

function Choice({ name, checked, onChange, label, hint }: { name: string; checked: boolean; onChange: () => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 transition-colors hover:bg-muted/50 has-checked:border-blue-600 has-checked:bg-blue-600/5">
      <input type="radio" name={name} checked={checked} onChange={onChange} className="mt-0.5 accent-blue-600" />
      <span>
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
}
