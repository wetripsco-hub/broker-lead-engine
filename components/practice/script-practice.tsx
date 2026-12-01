"use client"

import { useEffect, useMemo, useState } from "react"
import { useRouter } from "next/navigation"
import { Check, Mic, Square, RotateCcw, ChevronRight, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { PACE_ADVICE, paceVerdict, tokenizeScript, type MatchState } from "@/lib/practice/match"
import { MIC_RATING_LABEL } from "@/lib/mic/check"
import { usePractice, type PracticePhase } from "./use-practice"

export interface PracticeUnit {
  id: string
  title: string
  lines: string[]
}
export interface PracticeGroup {
  id: string
  title: string
  items: PracticeUnit[]
}
export interface ItemProgress {
  best: number
  passed: boolean
  tries: number
}

const METER_TONE: Record<string, string> = {
  silent: "bg-red-500",
  quiet: "bg-amber-500",
  good: "bg-green-600",
  loud: "bg-red-500",
}

/** The script with words lighting up as the agent says them. */
function PracticeText({ lines, view, phase }: { lines: string[]; view: MatchState; phase: PracticePhase }) {
  const tokensByLine = useMemo(() => tokenizeScript(lines), [lines])
  const live = phase === "reading" || phase === "finishing"

  // Keep the next word to read in view on long parts.
  useEffect(() => {
    if (!live) return
    const el = document.getElementById(`pw-${view.pos}`)
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches
    el?.scrollIntoView({ block: "nearest", behavior: reduce ? "auto" : "smooth" })
  }, [view.pos, live])

  let index = 0
  return (
    <div className="space-y-3 text-lg leading-relaxed sm:text-xl sm:leading-relaxed" aria-label="Script to read aloud">
      {tokensByLine.map((tokens, li) => (
        <p key={li}>
          {tokens.map((t) => {
            const i = index++
            const status = view.status[i]
            const current = live && i === view.pos && !t.skip
            let cls = ""
            if (!t.skip) {
              if (current) cls = "bg-yellow-200 text-yellow-950 dark:bg-yellow-500/40 dark:text-yellow-50 rounded px-0.5"
              else if (status === "read") cls = "bg-green-100 text-green-900 dark:bg-green-900/40 dark:text-green-200 rounded px-0.5"
              else if (status === "skipped") cls = "bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-200 rounded px-0.5 underline decoration-wavy decoration-red-500"
              else if (live) cls = "text-muted-foreground"
            }
            return (
              <span key={i}>
                <span id={`pw-${i}`} className={cls} data-status={t.skip ? "punct" : current ? "current" : status}>
                  {t.raw}
                </span>
                {t.spaceAfter ? " " : ""}
              </span>
            )
          })}
        </p>
      ))}
    </div>
  )
}

export function ScriptPractice({
  groups,
  progress,
  requiredSections,
  passMark,
}: {
  groups: PracticeGroup[]
  progress: Record<string, ItemProgress>
  /** Script parts the admin asked this agent to pass (highlighted in the list). */
  requiredSections: string[]
  passMark: number
}) {
  const router = useRouter()
  const all = useMemo(() => groups.flatMap((g) => g.items.map((item) => ({ group: g, item }))), [groups])
  const required = useMemo(() => new Set(requiredSections), [requiredSections])

  // Start on the first required part not passed yet, else the first part.
  const [selectedId, setSelectedId] = useState<string>(() => {
    const firstTodo = all.find(({ group, item }) => required.has(group.id) && !progress[item.id]?.passed)
    return (firstTodo ?? all[0])?.item.id ?? ""
  })
  const [local, setLocal] = useState<Record<string, ItemProgress>>({})
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [deviceId, setDeviceId] = useState<string>("")

  const selected = all.find((x) => x.item.id === selectedId) ?? all[0]
  const p = usePractice(selected?.item.id ?? "", selected?.item.lines ?? [], deviceId || null)

  // Microphones (names appear once the browser has allowed the microphone).
  useEffect(() => {
    if (!navigator.mediaDevices?.enumerateDevices) return
    const load = () => navigator.mediaDevices.enumerateDevices().then((d) => setDevices(d.filter((x) => x.kind === "audioinput"))).catch(() => {})
    load()
    navigator.mediaDevices.addEventListener?.("devicechange", load)
    return () => navigator.mediaDevices.removeEventListener?.("devicechange", load)
  }, [p.phase === "quiet"])

  // When a try is saved: remember it here at once, and refresh the server numbers.
  const saved = p.outcome?.saved
  useEffect(() => {
    if (!selected || !saved || saved.error || saved.accuracy === undefined) return
    setLocal((prev) => {
      const old = prev[selected.item.id] ?? progress[selected.item.id] ?? { best: 0, passed: false, tries: 0 }
      return { ...prev, [selected.item.id]: { best: Math.max(old.best, saved.accuracy!), passed: old.passed || !!saved.passed, tries: old.tries + 1 } }
    })
    router.refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [saved])

  const prog = (id: string): ItemProgress | undefined => local[id] ?? progress[id]
  const busy = p.phase === "starting" || p.phase === "quiet" || p.phase === "reading" || p.phase === "finishing"
  const index = all.findIndex((x) => x.item.id === selected?.item.id)
  const next = all[index + 1]
  const passedCount = all.filter(({ item }) => prog(item.id)?.passed).length

  function choose(id: string) {
    if (!busy) setSelectedId(id)
  }

  if (!selected) return <p className="text-sm text-muted-foreground">No script parts to practise.</p>

  const o = p.outcome
  const finalAccuracy = o?.saved && !o.saved.error && o.saved.accuracy !== undefined ? o.saved.accuracy : o?.accuracy
  const didPass = o?.saved && !o.saved.error ? !!o.saved.passed : o ? o.accuracy >= passMark : false

  return (
    <div className="grid gap-5 lg:grid-cols-[17rem_minmax(0,1fr)]">
      {/* Which part */}
      <aside>
        <p className="mb-2 text-xs text-muted-foreground tabular-nums">
          {passedCount}/{all.length} parts passed
        </p>
        <label className="lg:hidden">
          <span className="sr-only">Choose a script part</span>
          <select
            className="h-10 w-full rounded-md border border-input bg-transparent px-2 text-sm"
            value={selected.item.id}
            disabled={busy}
            onChange={(e) => choose(e.target.value)}
          >
            {groups.map((g) => (
              <optgroup key={g.id} label={g.title}>
                {g.items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {prog(it.id)?.passed ? "✓ " : ""}
                    {it.title}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <nav className="hidden max-h-[70vh] space-y-3 overflow-y-auto pr-1 lg:block" aria-label="Script parts">
          {groups.map((g) => (
            <div key={g.id}>
              <p className="flex items-center gap-1.5 px-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                {g.title}
                {required.has(g.id) && <span className="rounded bg-amber-100 px-1 text-[10px] normal-case text-amber-900 dark:bg-amber-900/40 dark:text-amber-200">Required</span>}
              </p>
              <ul className="mt-1 space-y-0.5">
                {g.items.map((it) => {
                  const pr = prog(it.id)
                  const active = it.id === selected.item.id
                  return (
                    <li key={it.id}>
                      <button
                        type="button"
                        disabled={busy && !active}
                        onClick={() => choose(it.id)}
                        aria-current={active ? "true" : undefined}
                        className={`flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors ${active ? "bg-primary/10 ring-1 ring-primary/30" : "hover:bg-muted"} disabled:opacity-50`}
                      >
                        <span className="min-w-0 flex-1 truncate">{it.title}</span>
                        {pr?.passed ? (
                          <span className="inline-flex shrink-0 items-center gap-0.5 text-xs font-medium text-green-700 dark:text-green-400">
                            <Check className="size-3" aria-hidden />
                            {Math.round(pr.best * 100)}%
                          </span>
                        ) : pr ? (
                          <span className="shrink-0 text-xs text-muted-foreground">best {Math.round(pr.best * 100)}%</span>
                        ) : null}
                      </button>
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
        </nav>
      </aside>

      {/* Practice area */}
      <section className="min-w-0 space-y-4">
        <div className="rounded-xl border bg-card p-4 shadow-sm sm:p-5">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-medium">
              {selected.group.title} <span className="text-muted-foreground">· {selected.item.title}</span>
            </h2>
            <span className="text-xs text-muted-foreground">Pass mark: {Math.round(passMark * 100)}%</span>
          </div>
          <PracticeText lines={selected.item.lines} view={p.view} phase={p.phase} />
        </div>

        <div className="space-y-3 rounded-xl border bg-card p-4 shadow-sm sm:p-5">
          <div className="flex flex-wrap items-center gap-3">
            {!busy ? (
              <Button type="button" onClick={() => void p.start()}>
                {o ? <RotateCcw className="size-4" /> : <Mic className="size-4" />}
                {o ? "Try again" : "Start reading"}
              </Button>
            ) : (
              <Button type="button" variant="outline" onClick={() => void p.finish()} disabled={p.phase === "starting" || p.phase === "finishing"}>
                <Square className="size-4" />
                {p.phase === "finishing" ? "Checking…" : "Finish"}
              </Button>
            )}
            {devices.length > 1 && (
              <label className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                Microphone
                <select
                  className="h-8 max-w-56 rounded-md border border-input bg-transparent px-2 text-xs text-foreground"
                  value={deviceId}
                  disabled={busy}
                  onChange={(e) => setDeviceId(e.target.value)}
                >
                  <option value="">Default</option>
                  {devices.map((d, i) => (
                    <option key={d.deviceId || i} value={d.deviceId}>
                      {d.label || `Microphone ${i + 1}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>

          {/* Mic quality assistant */}
          <div>
            <div
              className="h-2.5 overflow-hidden rounded-full bg-muted"
              role="meter"
              aria-label="Your voice level"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(p.meter * 100)}
            >
              <div
                className={`h-full transition-[width] duration-75 ${p.phase === "reading" && p.hint ? METER_TONE[p.hint.hint] : "bg-green-600"}`}
                style={{ width: `${Math.round(p.meter * 100)}%` }}
              />
            </div>
            <p className="mt-1.5 min-h-5 text-xs text-muted-foreground" aria-live="polite">
              {p.phase === "starting" && "Starting the microphone…"}
              {p.phase === "quiet" && "Stay quiet for a moment… (we measure the noise in your room)"}
              {p.phase === "reading" && (p.hint ? <span className={p.hint.hint === "good" ? "text-green-700 dark:text-green-400" : "font-medium text-amber-700 dark:text-amber-400"}>{p.hint.message}</span> : "Read the highlighted words out loud, at a normal speed.")}
              {p.phase === "finishing" && "Checking what you said…"}
              {p.phase === "idle" && !p.error && !o && "Press Start, wait a second, then read the text above out loud, like on a real call."}
            </p>
          </div>

          {p.error && (
            <p className="flex items-start gap-1.5 text-sm text-destructive" role="alert">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {p.error}
            </p>
          )}
        </div>

        {o && (
          <div className="space-y-3 rounded-xl border bg-card p-4 shadow-sm sm:p-5" aria-live="polite">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <p className="text-3xl font-semibold tabular-nums">{Math.round((finalAccuracy ?? 0) * 100)}%</p>
              <p className={`text-sm font-medium ${didPass ? "text-green-700 dark:text-green-400" : "text-amber-700 dark:text-amber-400"}`}>
                {didPass ? "Passed. Well done." : `Not yet. You need ${Math.round(passMark * 100)}% or more. Try again.`}
              </p>
            </div>
            <ul className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
              <li>
                <span className="text-muted-foreground">Words said right: </span>
                <span className="tabular-nums">
                  {o.saved && !o.saved.error && o.saved.wordsRead !== undefined ? o.saved.wordsRead : o.read}/{o.saved && !o.saved.error && o.saved.wordsTotal !== undefined ? o.saved.wordsTotal : o.total}
                </span>
                {o.skipped > 0 && <span className="text-muted-foreground"> ({o.skipped} skipped, shown in red above)</span>}
              </li>
              {o.wpm !== null && (
                <li>
                  <span className="text-muted-foreground">Speed: </span>
                  <span className="tabular-nums">{o.wpm} words/min.</span> {PACE_ADVICE[paceVerdict(o.wpm)]}
                </li>
              )}
              {o.longPauses > 0 && (
                <li>
                  <span className="text-muted-foreground">Pauses: </span>
                  {o.longPauses} long pause{o.longPauses === 1 ? "" : "s"}. Try to keep going smoothly.
                </li>
              )}
              {o.mic && (
                <li className="sm:col-span-2">
                  <span className="text-muted-foreground">Microphone: </span>
                  <span className={`font-medium ${o.mic.rating === "poor" ? "text-red-600" : o.mic.rating === "okay" ? "text-amber-600" : "text-green-700 dark:text-green-400"}`}>{MIC_RATING_LABEL[o.mic.rating]}.</span> {o.mic.message}
                </li>
              )}
            </ul>
            {o.saved?.error && <p className="text-xs text-destructive">This try was not saved: {o.saved.error}</p>}
            {didPass && next && (
              <Button type="button" variant="outline" size="sm" onClick={() => choose(next.item.id)}>
                Next part: {next.item.title}
                <ChevronRight className="size-4" />
              </Button>
            )}
          </div>
        )}
      </section>
    </div>
  )
}
