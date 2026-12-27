"use client"

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react"
import { ArrowUp, TriangleAlert, Undo2 } from "lucide-react"
import { agentNames } from "@/lib/call-script/fill"
import { contactFirstNameOrNull } from "@/lib/voice-agents/names"
import { brandOf, campaignLines, type Campaign } from "@/lib/copilot/campaign"
import { instantLines, matchInstant, scriptLines, type LiveVars, type ReadyLine } from "@/lib/copilot/instant"
import type { LiveEvent } from "@/lib/copilot/live-answer"
import { beingRead, emptyLive, liveReducer, type LiveLine } from "@/lib/copilot/live-lines"
import { RECORDING_REMINDER, type ClaudePanelStatus, type CopilotContext } from "@/lib/copilot/types"
import { Notice, StatusLine } from "./copilot-panel"
import { CopilotSwitch } from "./copilot-switch"
import { newWords, spokenWords, toTurns } from "@/lib/copilot/transcript"
import { useTranscription, type MediaSources } from "./use-transcription"

interface LivePanelProps {
  leadId: string
  initialOn: boolean
  callId: string | null
  /** Dialing or on a live call: the only time transcription may run. */
  callLive: boolean
  callEnded: boolean
  /** Plain 1-9 choose a line only while the phone keypad is hidden; Alt+1-9 always do. */
  digitKeysFree: boolean
  contactName: string | null
  agentName: string | null
  callbackPhone: string | null
  /** Another brand's script ("" = not written yet); null = LoadLinkers. */
  campaignScript: string | null
  getSources: () => MediaSources
  /** Latest full transcript ("Broker: …\nAgent: …"), for saving after the call. */
  onTranscript: (text: string) => void
  /** Both sides of the call are being transcribed. */
  onListening?: () => void
  /** Shown above the transcript once the call is over. */
  afterCall?: React.ReactNode
}

/** A sentence can arrive in two pieces; this short wait joins them before asking the AI. */
const JOIN_MS = 250
/**
 * No new words for this long = they have stopped. Deepgram's own end-of-sentence signal can come
 * 3 seconds late; while someone is talking, new words arrive about once a second.
 */
const NO_ENDPOINT_MS = 1200
/** A finished question needs less waiting. */
const QUESTION_MS = 700
const URDU_KEY = "copilot-means-urdu"
const FILLER = /^((uh|um|hm+|mm+|mhm|huh|yeah|yep|yes|okay|ok|right|sure|hello|hi|hey)[\s,.!?-]*)+$/i

type Ai = { kind: "idle" } | { kind: "thinking" } | { kind: "error"; reason: string }

const ready = (l: ReadyLine, source: "instant" | "script", now: number): LiveLine => ({
  say: l.say,
  ask: l.ask,
  means: l.means.en,
  meansUr: l.means.ur,
  label: l.label,
  source,
  seconds: 0,
  shownAt: now,
})

/** The admin's call screen: one line to read aloud, with the next answer waiting underneath. */
export function LivePanel(props: LivePanelProps) {
  const { leadId, callId, callLive, callEnded, digitKeysFree, contactName, agentName, callbackPhone, campaignScript, getSources, onTranscript, onListening } = props
  const [on, setOn] = useState(props.initialOn)
  const [ctx, setCtx] = useState<(CopilotContext & { campaign: Campaign | null }) | null>(null)
  const [claude, setClaude] = useState<ClaudePanelStatus | null>(null)
  const [live, dispatch] = useReducer(liveReducer, emptyLive)
  const [ai, setAi] = useState<Ai>({ kind: "idle" })
  const [note, setNote] = useState<string | null>(null)
  const [urdu, setUrdu] = useState(() => {
    try {
      return localStorage.getItem(URDU_KEY) === "1"
    } catch {
      return false
    }
  })
  function changeUrdu(next: boolean) {
    setUrdu(next)
    try {
      localStorage.setItem(URDU_KEY, next ? "1" : "0")
    } catch {
      /* not remembered: fine */
    }
  }

  useEffect(() => {
    let cancelled = false
    fetch(`/api/copilot/context?leadId=${encodeURIComponent(leadId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((c) => !cancelled && setCtx(c))
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [leadId])

  // Start Claude when the call starts, stop it with the call. 404 = this is not the local app: Gemini answers.
  useEffect(() => {
    if (!on || !callLive) return
    let cancelled = false
    fetch("/api/copilot/claude", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ leadId }) })
      .then((r) => (r.ok ? r.json() : null))
      .then((s: ClaudePanelStatus | null) => !cancelled && setClaude(s))
      .catch(() => {})
    return () => {
      cancelled = true
      fetch("/api/copilot/claude", { method: "DELETE", keepalive: true }).catch(() => {})
    }
  }, [on, callLive, leadId])

  // ── Ready-made lines ──
  const mcStatus = ctx?.lead.mcStatus ?? null
  const vars: LiveVars = useMemo(
    () => ({
      contact: contactFirstNameOrNull(contactName),
      me: agentNames(agentName).firstName,
      phone: callbackPhone,
      authorityActive: mcStatus === null || (/active|authorized/i.test(mcStatus) && !/inactive|not/i.test(mcStatus)),
    }),
    [contactName, agentName, callbackPhone, mcStatus],
  )
  // The page already knows the script, so a LoadLinkers line never shows on another brand's lead.
  const campaign = useMemo(
    () => ctx?.campaign ?? (!ctx && campaignScript !== null ? { name: "", script: campaignScript } : null),
    [ctx, campaignScript],
  )
  const { instants, steps } = useMemo(
    () => (campaign ? campaignLines(campaign, vars) : { instants: instantLines(vars), steps: scriptLines(vars) }),
    [campaign, vars],
  )
  // Until something else is chosen, the opener is the line on screen.
  const main = live.main ?? ready(steps[0], "script", 0)

  // ── Asking the AI: one question at a time, the newest wins ──
  const abortRef = useRef<AbortController | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const turnRef = useRef(0)
  const urduRef = useRef(urdu)
  urduRef.current = urdu
  const getTurnsRef = useRef<ReturnType<typeof useTranscription>["getTurns"]>(() => [])
  const agentSaidRef = useRef("")

  const stopAsking = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    abortRef.current?.abort()
    abortRef.current = null
  }, [])

  const askAi = useCallback(
    async (turn: number, heardAt: number) => {
      const ctl = new AbortController()
      abortRef.current = ctl
      setAi({ kind: "thinking" })
      const fail = (reason: string) => !ctl.signal.aborted && setAi({ kind: "error", reason })
      let text: { say: string; ask: string; means: string } | null = null
      const show = (seconds: number | null, provider: "claude" | "gemini") => {
        if (!text || ctl.signal.aborted) return
        const line: LiveLine = { ...text, source: provider, label: provider === "claude" ? "Claude" : "Gemini", seconds, shownAt: Date.now() }
        dispatch({ type: "answer", turn, now: Date.now(), line, agentSaid: agentSaidRef.current })
      }
      try {
        const res = await fetch("/api/copilot/live", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ leadId, callId, turns: getTurnsRef.current().slice(-12), urdu: urduRef.current }),
          signal: ctl.signal,
        })
        if (!res.ok || !res.body) {
          const body = (await res.json().catch(() => null)) as { reason?: string } | null
          return fail(body?.reason ?? `the app's server answered with an error (${res.status}).`)
        }
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ""
        for (;;) {
          const { value, done } = await reader.read()
          if (ctl.signal.aborted) return
          buffer += value ?? ""
          const parts = buffer.split("\n")
          buffer = parts.pop() ?? ""
          for (const p of parts) {
            const e = JSON.parse(p) as LiveEvent
            if (e.type === "text") {
              text = { say: e.say, ask: e.ask, means: e.means }
              show(null, "claude")
            } else if (e.type === "done") {
              show((Date.now() - heardAt) / 1000, e.provider)
              setNote(e.note ?? null)
              return setAi({ kind: "idle" })
            } else return fail(e.reason)
          }
          if (done) return fail("the answer stopped halfway.")
        }
      } catch {
        fail("the app's server could not be reached.")
      }
    },
    [leadId, callId],
  )

  const { bubbles, status, detail, getTurns } = useTranscription({
    enabled: on && callLive,
    getSources,
    onBrokerActivity: noop,
    onBrokerUtterance: noop,
    precise: true,
    brand: campaign && brandOf(campaign),
  })
  getTurnsRef.current = getTurns
  agentSaidRef.current = bubbles
    .filter((b) => b.speaker === "agent")
    .slice(-3)
    .map((b) => `${b.text} ${b.interim}`)
    .join(" ")

  // ── The broker finished a sentence ──
  const heardRef = useRef({ id: 0, text: "" })
  const mainRef = useRef(main)
  mainRef.current = main
  const instantsRef = useRef(instants)
  instantsRef.current = [...instants, ...steps]

  const heard = useCallback(
    (id: number, text: string, stoppedAt: number, waited: boolean) => {
      const last = heardRef.current
      const said = newWords(last.id === id ? last.text : "", text)
      if (!said) return
      heardRef.current = { id, text }
      const now = Date.now()
      const filler = FILLER.test(said)
      // "Uh-huh" while a line is being read is not a new question.
      if (filler && turnRef.current > 0 && beingRead(mainRef.current, now, agentSaidRef.current)) return

      const match = matchInstant(said, agentSaidRef.current)
      const line = instantsRef.current.find((l) => l.id === match)
      if (turnRef.current === 0) dispatch({ type: "pick", line: { ...mainRef.current, shownAt: now } })
      const turn = ++turnRef.current
      stopAsking()
      setAi({ kind: "idle" })
      setNote(null)
      dispatch({ type: "broker", now, instant: line ? ready(line, "instant", now) : null })
      // They only said hello: the opener is the right line.
      if (filler && turn === 1) return
      timerRef.current = setTimeout(() => askAi(turn, stoppedAt), waited ? 0 : JOIN_MS)
    },
    [askAi, stopAsking],
  )

  const lastBroker = bubbles.findLast((b) => b.speaker === "broker" && (b.text || b.interim))
  const lastId = lastBroker?.id ?? 0
  const lastClosed = lastBroker?.closed ?? false
  const lastTextRef = useRef("")
  lastTextRef.current = lastBroker ? `${lastBroker.text} ${lastBroker.interim}`.trim() : ""
  // Only new words restart the wait, not a changed comma.
  const lastWords = spokenWords(lastTextRef.current).join(" ")
  const stoppedAtRef = useRef(0)
  useEffect(() => {
    stoppedAtRef.current = Date.now()
  }, [lastId, lastWords])
  useEffect(() => {
    if (!lastId || !on || !callLive) return
    const tell = (waited: boolean) => heard(lastId, lastTextRef.current, stoppedAtRef.current, waited)
    if (lastClosed) return tell(false)
    const t = setTimeout(() => tell(true), lastTextRef.current.endsWith("?") ? QUESTION_MS : NO_ENDPOINT_MS)
    return () => clearTimeout(t)
  }, [lastId, lastWords, lastClosed, on, callLive, heard])

  useEffect(() => {
    if (!on || !callLive) {
      stopAsking()
      setAi({ kind: "idle" })
    }
  }, [on, callLive, stopAsking])
  useEffect(() => stopAsking, [stopAsking])

  // Hand the transcript up so it can be saved when the call ends.
  useEffect(() => {
    onTranscript(
      toTurns(bubbles, true)
        .map((t) => `${t.speaker === "broker" ? "Broker" : "Agent"}: ${t.text}`)
        .join("\n"),
    )
  }, [bubbles, onTranscript])

  useEffect(() => {
    if (status === "live") onListening?.()
  }, [status, onListening])

  // ── Buttons and keys ──
  const pick = useCallback((l: ReadyLine, source: "instant" | "script") => dispatch({ type: "pick", line: ready(l, source, Date.now()) }), [])
  const bringUp = useCallback(() => dispatch({ type: "bringUp", now: Date.now() }), [])
  const showLines = on && !callEnded
  useEffect(() => {
    if (!showLines) return
    function onKey(e: KeyboardEvent) {
      const t = e.target as HTMLElement | null
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return
      if (e.ctrlKey || e.metaKey || e.shiftKey || e.repeat) return
      if (e.altKey && e.key === "Enter") {
        e.preventDefault()
        return bringUp()
      }
      const digit = e.code.match(/^Digit([1-9])$/)?.[1]
      if (!digit || !(e.altKey || digitKeysFree)) return
      const line = instants[Number(digit) - 1]
      if (!line) return
      e.preventDefault()
      pick(line, "instant")
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [showLines, digitKeysFree, instants, pick, bringUp])

  const scrollRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: "smooth" })
  }, [bubbles])

  const newest = live.under ?? main
  const means = urdu && newest.meansUr ? newest.meansUr : newest.means
  const spoken = bubbles.filter((b) => b.text || b.interim)

  return (
    <aside
      aria-label="Live copilot"
      className="flex w-full max-w-sm flex-col overflow-hidden rounded-2xl border bg-card shadow-2xl md:max-h-[90vh] md:w-[600px] md:max-w-none xl:w-[680px]"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Live Copilot</h2>
          {ctx && (
            <p className="truncate text-xs text-muted-foreground">
              {[ctx.lead.contactName, ctx.lead.companyName, ctx.lead.state, ctx.lead.mcStatus].filter(Boolean).join(" · ")}
            </p>
          )}
        </div>
        <div className="flex items-center gap-4">
          <CopilotSwitch label="Explain in Roman Urdu" on={urdu} onChange={changeUrdu} />
          <CopilotSwitch on={on} onChange={setOn} />
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
        {callEnded && props.afterCall}
        {!on && !callEnded && (
          <p className="text-xs text-muted-foreground">
            Copilot is off. Turn it on to transcribe this call and get the next line to say. Nothing is sent to any
            service while it is off.
          </p>
        )}

        {showLines && (
          <>
            {ctx?.announceRecording && (
              <p className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
                <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  Say at the start: <em>&ldquo;{RECORDING_REMINDER}&rdquo;</em>
                </span>
              </p>
            )}

            {claude && !claude.signedIn && <Notice tone="error">{claude.text}</Notice>}

            <div className="flex min-h-5 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <p className="text-sm text-muted-foreground">
                {means && (
                  <>
                    <span className="font-medium text-foreground">They mean:</span> {means}
                  </>
                )}
              </p>
              <div className="flex min-w-0 max-w-full items-center gap-3">
                {claude?.signedIn && <p className="text-xs text-muted-foreground">{claude.text}</p>}
                <StatusLine status={status} detail={detail} callLive={callLive} />
              </div>
            </div>

            {/* The line to read */}
            <section aria-label="Say this now" className="min-h-[12.75rem] shrink-0 rounded-xl border-2 border-blue-600/60 bg-blue-600/5 p-4">
              <div className="mb-1.5 flex items-center justify-between text-xs text-muted-foreground">
                <Source line={main} />
                {live.previous && (
                  <button type="button" onClick={() => dispatch({ type: "back", now: Date.now() })} className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted hover:text-foreground">
                    <Undo2 className="size-3" aria-hidden /> Previous line
                  </button>
                )}
              </div>
              <p className="text-[28px] font-semibold leading-[1.25] tracking-tight">{main.say}</p>
              {main.ask && <p className="mt-3 text-xl font-medium leading-snug text-blue-700 dark:text-blue-300">{main.ask}</p>}
            </section>

            {/* The AI's answer, waiting. The space is kept free so the buttons below never move. */}
            <div className="min-h-[6.75rem] shrink-0">
            {live.under ? (
              <button
                type="button"
                onClick={bringUp}
                className="w-full rounded-xl border bg-background px-4 py-3 text-left transition-colors duration-150 hover:border-blue-600/50 hover:bg-muted/40"
              >
                <span className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
                  <Source line={live.under} />
                  <span className="flex items-center gap-1 font-medium text-foreground">
                    <ArrowUp className="size-3" aria-hidden /> Use this (Alt+Enter)
                  </span>
                </span>
                <span className="block text-lg leading-snug">
                  {live.under.say} {live.under.ask && <span className="text-blue-700 dark:text-blue-300">{live.under.ask}</span>}
                </span>
              </button>
            ) : (
              <>
                {ai.kind === "thinking" && live.slot === null && <p className="px-1 text-xs text-muted-foreground">Writing an answer…</p>}
                {ai.kind === "error" && <Notice tone="error">No AI answer: {ai.reason}</Notice>}
              </>
            )}
            </div>
            {note && <Notice>Answered by Gemini: {note}</Notice>}

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Call steps">
              {steps.map((l) => (
                <button key={l.id} type="button" onClick={() => pick(l, "script")} className="rounded-md bg-foreground px-2.5 py-1.5 text-xs font-medium text-background transition-opacity hover:opacity-80">
                  {l.label}
                </button>
              ))}
              <span
                className="ml-auto text-[11px] text-muted-foreground"
                title={digitKeysFree ? undefined : "Hide the keypad to use 1 to 9 without Alt. While it is open, digits send phone tones."}
              >
                {digitKeysFree ? "Keys 1 to 9 pick an answer" : "Alt+1 to 9 pick an answer"}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4" role="group" aria-label="Instant answers">
              {instants.map((l, i) => (
                <button key={l.id} type="button" onClick={() => pick(l, "instant")} className="flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs transition-colors hover:bg-muted">
                  {i < 9 && <kbd className="rounded bg-muted px-1 font-mono text-[11px] text-muted-foreground">{i + 1}</kbd>}
                  <span className="truncate">{l.label}</span>
                </button>
              ))}
            </div>
          </>
        )}

        {on && (
          <>
            <div
              ref={scrollRef}
              aria-label="Live transcript"
              className="h-28 shrink-0 space-y-1 overflow-y-auto rounded-lg border bg-muted/20 p-2.5 text-xs leading-snug"
            >
              {spoken.length === 0 && (
                <p className="text-muted-foreground">{callLive ? "Listening…" : callEnded ? "No transcript for this call." : "Transcript appears once the call connects."}</p>
              )}
              {spoken.map((b) => (
                <p key={b.id}>
                  <span className={`font-medium ${b.speaker === "agent" ? "text-blue-700 dark:text-blue-300" : "text-foreground"}`}>
                    {b.speaker === "agent" ? "You: " : "Broker: "}
                  </span>
                  {b.text} <span className="italic text-muted-foreground">{b.interim}</span>
                </p>
              ))}
            </div>
            <p className="text-[11px] leading-snug text-muted-foreground">
              Call audio is sent to Deepgram for transcription, and the transcript to{" "}
              {claude?.signedIn ? "Anthropic (Claude), or Google Gemini if Claude can't answer," : "Google Gemini"} for the next line.
            </p>
          </>
        )}
      </div>
    </aside>
  )
}

function noop() {}

function Source({ line }: { line: LiveLine }) {
  if (line.source === "script") return <span>{line.label}</span>
  const time = line.seconds === null ? "writing…" : `${line.seconds.toFixed(1)} s`
  return (
    <span className="tabular-nums">
      {line.source === "instant" ? `${line.label} · instant` : line.label} · {time}
    </span>
  )
}
