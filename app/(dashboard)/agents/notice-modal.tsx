"use client"

import { useState, useTransition } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Field, Modal, selectClass } from "@/components/earnings/modal"
import { BLOCK_CHOICES, MESSAGE_MAX, TITLE_MAX } from "@/lib/notices"
import { formatPkt } from "@/lib/presence"
import { deleteNoticeTemplate, endNotice, liftCallStop, saveNoticeTemplate, sendNotice } from "./notice-actions"

export type NoticeState = "ended" | "calls_off" | "active" | "read"

export interface NoticeView {
  id: string
  title: string
  message: string
  display: "ticker" | "popup" | "both"
  created_at: string
  acknowledged_at: string | null
  state: NoticeState
  /** "Calls off until …" / what training is left, when calls are stopped. */
  blockText: string | null
}

export interface NoticeTemplate {
  id: string
  name: string
  title: string
  message: string
}

export interface SectionOption {
  id: string
  title: string
  parts: number
}

const STATE_LABEL: Record<NoticeState, { text: string; cls: string }> = {
  calls_off: { text: "Calls off", cls: "bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300" },
  active: { text: "Showing", cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" },
  read: { text: "Read", cls: "bg-green-100 text-green-700 dark:bg-green-900/40 dark:text-green-300" },
  ended: { text: "Ended", cls: "bg-muted text-muted-foreground" },
}

/** Send a notice to one agent (ticker or popup, optional call stop) and see/end earlier ones. */
export function NoticeModal({
  agent,
  notices,
  templates,
  sections,
  prefillMessage,
  onClose,
}: {
  agent: { id: string; name: string }
  notices: NoticeView[]
  templates: NoticeTemplate[]
  sections: SectionOption[]
  prefillMessage?: string
  onClose: () => void
}) {
  const [title, setTitle] = useState("")
  const [message, setMessage] = useState(prefillMessage ?? "")
  const [display, setDisplay] = useState<"ticker" | "popup" | "both">("both")
  const [block, setBlock] = useState<string>("none")
  const [picked, setPicked] = useState<string[]>([])
  const [requireMic, setRequireMic] = useState(true)
  const [templateId, setTemplateId] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [isPending, startTransition] = useTransition()

  const training = block === "training"
  const template = templates.find((t) => t.id === templateId)

  function applyTemplate(id: string) {
    setTemplateId(id)
    const t = templates.find((x) => x.id === id)
    if (t) {
      setTitle(t.title)
      setMessage(t.message)
    }
  }

  function toggleSection(id: string) {
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))
  }

  function run(fn: () => Promise<{ error: string | null }>, ok: string, close = false) {
    setError(null)
    startTransition(async () => {
      const r = await fn()
      if (r.error) setError(r.error)
      else {
        toast.success(ok)
        if (close) onClose()
      }
    })
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    run(
      () => sendNotice(agent.id, { title, message, display, block, sections: training ? picked : [], requireMic: training && requireMic }),
      `Notice sent to ${agent.name}`,
      true,
    )
  }

  return (
    <Modal title={`Notice — ${agent.name}`} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4 text-sm">
        {templates.length > 0 && (
          <Field label="Start from a saved message" htmlFor="notice-template">
            <div className="flex gap-2">
              <select id="notice-template" className={selectClass} value={templateId} onChange={(e) => applyTemplate(e.target.value)}>
                <option value="">— write my own —</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              {template && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="shrink-0 text-xs text-muted-foreground hover:text-destructive"
                  disabled={isPending}
                  onClick={() => {
                    const id = template.id
                    setTemplateId("")
                    run(() => deleteNoticeTemplate(id), "Saved message deleted")
                  }}
                >
                  Delete saved
                </Button>
              )}
            </div>
          </Field>
        )}

        <Field label="Title" htmlFor="notice-title-input">
          <Input id="notice-title-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TITLE_MAX} placeholder="Notice from admin" className="h-9 text-sm" />
        </Field>

        <Field label="Message (any language)" htmlFor="notice-message-input" hint={`${message.length}/${MESSAGE_MAX}`}>
          <Textarea id="notice-message-input" value={message} onChange={(e) => setMessage(e.target.value)} rows={5} maxLength={MESSAGE_MAX} className="text-sm" required />
        </Field>

        <fieldset className="space-y-1.5">
          <legend className="text-xs text-muted-foreground">How it shows on the agent&apos;s screen</legend>
          <label className="flex items-start gap-2">
            <input type="radio" name="notice-display" className="mt-0.5 accent-primary" checked={display === "both"} onChange={() => setDisplay("both")} />
            <span>
              <span className="font-medium">Both</span> <span className="text-xs text-muted-foreground">— popup until they click &quot;I have read this&quot;, and the ticker keeps running after</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="notice-display" className="mt-0.5 accent-primary" checked={display === "popup"} onChange={() => setDisplay("popup")} />
            <span>
              <span className="font-medium">Popup</span> <span className="text-xs text-muted-foreground">— on every page until they click &quot;I have read this&quot;</span>
            </span>
          </label>
          <label className="flex items-start gap-2">
            <input type="radio" name="notice-display" className="mt-0.5 accent-primary" checked={display === "ticker"} onChange={() => setDisplay("ticker")} />
            <span>
              <span className="font-medium">Ticker</span> <span className="text-xs text-muted-foreground">— scrolling banner across the top, until you end it</span>
            </span>
          </label>
        </fieldset>

        <Field label="Calls" htmlFor="notice-block" hint="Only outbound calls stop. The agent still sees their leads, messages and training.">
          <select id="notice-block" className={selectClass} value={block} onChange={(e) => setBlock(e.target.value)}>
            {BLOCK_CHOICES.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </select>
        </Field>

        {training && (
          <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
            <p className="text-xs font-medium">Calls come back automatically once the agent has done this after the notice:</p>
            <label className="flex items-center gap-2">
              <input type="checkbox" className="size-4 accent-primary" checked={requireMic} onChange={(e) => setRequireMic(e.target.checked)} />
              Pass the Mic check
            </label>
            <p className="pt-1 text-xs text-muted-foreground">Pass every part (85% or more) of:</p>
            <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
              {sections.map((s) => (
                <label key={s.id} className="flex items-center gap-2">
                  <input type="checkbox" className="size-4 accent-primary" checked={picked.includes(s.id)} onChange={() => toggleSection(s.id)} />
                  <span>
                    {s.title} <span className="text-xs text-muted-foreground">({s.parts} part{s.parts === 1 ? "" : "s"})</span>
                  </span>
                </label>
              ))}
            </div>
          </div>
        )}

        {error && <p className="text-xs text-destructive">{error}</p>}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-xs"
            disabled={isPending || !message.trim()}
            onClick={() => run(() => saveNoticeTemplate(title || message.slice(0, 30), title, message), "Saved as a template")}
          >
            Save as template
          </Button>
          <div className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" size="sm" disabled={isPending || !message.trim()}>
              {isPending ? "Sending…" : "Send notice"}
            </Button>
          </div>
        </div>
      </form>

      <div className="mt-5 border-t pt-4">
        <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Earlier notices</h3>
        {notices.length === 0 ? (
          <p className="mt-2 text-xs text-muted-foreground">None yet.</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {notices.map((n) => (
              <li key={n.id} className="rounded-md border p-2.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-medium">{n.title}</span>
                  <span className={`rounded-full px-1.5 py-0.5 text-[11px] font-medium ${STATE_LABEL[n.state].cls}`}>{STATE_LABEL[n.state].text}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {n.display === "popup" ? "Popup" : n.display === "both" ? "Popup + ticker" : "Ticker"} · {formatPkt(n.created_at)}
                    {(n.display === "popup" || n.display === "both") && n.state !== "ended" && (n.acknowledged_at ? ` · read ${formatPkt(n.acknowledged_at)}` : " · not read yet")}
                  </span>
                </div>
                <p className="mt-1 line-clamp-2 whitespace-pre-wrap text-xs text-muted-foreground">{n.message}</p>
                {n.blockText && <p className="mt-1 text-xs font-medium text-red-700 dark:text-red-400">{n.blockText}</p>}
                {n.state !== "ended" && (
                  <div className="mt-2 flex gap-2">
                    {n.state === "calls_off" && (
                      <Button type="button" variant="outline" size="sm" className="h-7 text-xs" disabled={isPending} onClick={() => run(() => liftCallStop(n.id), "Calls are back on")}>
                        Calls back on
                      </Button>
                    )}
                    <Button type="button" variant="ghost" size="sm" className="h-7 text-xs" disabled={isPending} onClick={() => run(() => endNotice(n.id), "Notice ended")}>
                      End notice
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}
