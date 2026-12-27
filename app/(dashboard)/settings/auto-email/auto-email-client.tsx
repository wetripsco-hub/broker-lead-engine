"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import type { AutoEmailSettings, ReplyMode } from "@/lib/auto-email"
import { saveAutoEmailSettings } from "./actions"

interface Run {
  run_date: string
  slot_hour: number
  tz: string
  planned: number
  sent: number
  failed: number
  note: string | null
  created_at: string
  kind?: string
}
interface Opt {
  id: string
  name: string
}

const REPLY_MODES: Array<{ value: ReplyMode; label: string; hint: string }> = [
  { value: "off", label: "Off", hint: "You answer everything yourself." },
  { value: "draft", label: "Write a draft for me", hint: "The AI writes the answer. You read it and press Send." },
  {
    value: "send",
    label: "Send by itself",
    hint: "The AI sends its answer between 7 AM and 9 PM broker time. Discounts, complaints, calls and sign-ups still wait for you.",
  },
]
const HOURS = Array.from({ length: 24 }, (_, h) => h)
const hourLabel = (h: number) => `${h % 12 === 0 ? 12 : h % 12}:00 ${h < 12 ? "AM" : "PM"}`

export function AutoEmailClient({
  settings,
  templates,
  campaigns,
  agents,
  runs,
  waiting,
  due,
}: {
  settings: AutoEmailSettings
  templates: Opt[]
  campaigns: Opt[]
  agents: Opt[]
  runs: Run[]
  waiting: number
  /** Leads whose next follow-up is due now. Null = could not be counted. */
  due: number | null
}) {
  const [enabled, setEnabled] = useState(settings.enabled)
  const [templateId, setTemplateId] = useState(settings.templateId ?? "")
  const [campaignId, setCampaignId] = useState(settings.campaignId)
  const [senderAgentId, setSenderAgentId] = useState(settings.senderAgentId ?? "")
  const [perSlot, setPerSlot] = useState(String(settings.perSlot))
  const [hours, setHours] = useState<number[]>(settings.hours)
  const [skipWeekends, setSkipWeekends] = useState(settings.skipWeekends)
  const [followUps, setFollowUps] = useState(settings.followUps)
  const [mode, setMode] = useState<ReplyMode>(settings.replies.mode)
  const [pending, startTransition] = useTransition()
  const senderName = agents.find((a) => a.id === senderAgentId)?.name ?? "the sender"

  const today = new Date().toISOString().slice(0, 10)
  const sentRecent = runs.filter((r) => r.run_date >= today || r.created_at.slice(0, 10) === today).reduce((a, r) => a + r.sent, 0)

  function toggleHour(h: number) {
    setHours((cur) => (cur.includes(h) ? cur.filter((x) => x !== h) : [...cur, h].sort((a, b) => a - b)))
  }

  function setStep(i: number, change: Partial<(typeof followUps.steps)[number]>) {
    setFollowUps({ ...followUps, steps: followUps.steps.map((s, k) => (k === i ? { ...s, ...change } : s)) })
  }

  function save() {
    startTransition(async () => {
      const res = await saveAutoEmailSettings({
        enabled,
        templateId: templateId || null,
        campaignId,
        senderAgentId: senderAgentId || null,
        perSlot: Number(perSlot),
        hours,
        skipWeekends,
        followUps,
        replies: { mode, since: settings.replies.since },
      })
      if (res.error) toast.error(res.error)
      else toast.success("Saved")
    })
  }

  const sel = "w-full rounded-md border bg-background px-3 py-2 text-sm"

  return (
    <div className="space-y-6">
      <div>
        <Link href="/settings" className="text-xs text-muted-foreground hover:text-foreground">
          ← Settings
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Auto email</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Sends the first email to leads that have never been emailed, then the follow-ups, at each broker&apos;s own local time. It needs an
          hourly call from cron-job.org to /api/auto-email/run (same Authorization header as the other cron jobs).
        </p>
      </div>

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-1" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          <span>
            <span className="font-medium">Auto email on</span>
            <span className="block text-xs text-muted-foreground">While off, nothing is sent automatically.</span>
          </span>
        </label>

        <div className="space-y-1.5">
          <label className="text-xs text-muted-foreground">Email template</label>
          <select className={sel} value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
            <option value="">Choose a template…</option>
            {templates.map((t) => (
              <option key={t.id} value={t.id}>{t.name}</option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-muted-foreground">Which leads (campaign)</label>
          <select className={sel} value={campaignId} onChange={(e) => setCampaignId(e.target.value)}>
            {campaigns.map((c) => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-muted-foreground">Sender for leads with no agent</label>
          <select className={sel} value={senderAgentId} onChange={(e) => setSenderAgentId(e.target.value)}>
            <option value="">Choose…</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">Leads that have an agent are emailed in that agent&apos;s name.</p>
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-muted-foreground">Emails per slot (shared across timezones)</label>
          <input className={sel} type="number" min={0} max={50} value={perSlot} onChange={(e) => setPerSlot(e.target.value)} />
        </div>

        <div className="space-y-1.5">
          <label className="text-xs text-muted-foreground">Send at (broker&apos;s local time)</label>
          <div className="flex flex-wrap gap-1.5">
            {HOURS.map((h) => (
              <button
                key={h}
                type="button"
                onClick={() => toggleHour(h)}
                className={`rounded-md border px-2 py-1 text-xs ${hours.includes(h) ? "bg-primary text-primary-foreground" : "bg-background"}`}
              >
                {hourLabel(h)}
              </button>
            ))}
          </div>
        </div>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={skipWeekends} onChange={(e) => setSkipWeekends(e.target.checked)} />
          Skip Saturday and Sunday
        </label>
      </section>

      <section className="space-y-4 rounded-lg border bg-card p-5">
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={followUps.enabled}
            onChange={(e) => setFollowUps({ ...followUps, enabled: e.target.checked })}
          />
          <span>
            <span className="font-medium">Follow-ups on</span>
            <span className="block text-xs text-muted-foreground">
              Brokers who did not answer get another email in the same thread, at the hours above. Only leads that belong to{" "}
              {senderName}. It stops when they answer, pick up a call, or say no.
            </span>
          </span>
        </label>
        <div className="space-y-1.5">
          <label htmlFor="fu-slot" className="text-xs text-muted-foreground">Follow-ups per slot (shared across timezones)</label>
          <input
            id="fu-slot"
            className={sel}
            type="number"
            min={0}
            max={50}
            value={followUps.perSlot}
            onChange={(e) => setFollowUps({ ...followUps, perSlot: Number(e.target.value) })}
          />
        </div>
        {followUps.steps.map((step, i) => (
          <details key={i} className="rounded-md border px-3 py-2">
            <summary className="cursor-pointer text-sm">
              Follow-up {i + 1}, {step.days} day{step.days === 1 ? "" : "s"} after the email before it
            </summary>
            <div className="mt-3 space-y-3">
              <div className="space-y-1.5">
                <label htmlFor={`fu-days-${i}`} className="text-xs text-muted-foreground">Days to wait</label>
                <input id={`fu-days-${i}`} className={sel} type="number" min={1} max={60} value={step.days} onChange={(e) => setStep(i, { days: Number(e.target.value) })} />
              </div>
              <div className="space-y-1.5">
                <label htmlFor={`fu-body-${i}`} className="text-xs text-muted-foreground">
                  Text. The company address and the line about replying &quot;no&quot; are added for you.
                </label>
                <textarea id={`fu-body-${i}`} className={`${sel} min-h-56`} value={step.body} onChange={(e) => setStep(i, { body: e.target.value })} />
              </div>
            </div>
          </details>
        ))}
      </section>

      <section className="space-y-3 rounded-lg border bg-card p-5">
        <div>
          <h2 className="text-sm font-medium">AI salesperson</h2>
          <p className="text-xs text-muted-foreground">
            When a broker of {senderName} writes back, the AI answers and tries to win the sale. If they go quiet, it writes up to
            two more times. A &quot;no&quot; ends all automatic email to them. Answer brokers from this app, not from Spacemail, or
            the AI will not know that you answered.
          </p>
        </div>
        {REPLY_MODES.map((m) => (
          <label key={m.value} className="flex items-start gap-3 text-sm">
            <input type="radio" name="reply-mode" className="mt-1" checked={mode === m.value} onChange={() => setMode(m.value)} />
            <span>
              <span className="font-medium">{m.label}</span>
              <span className="block text-xs text-muted-foreground">{m.hint}</span>
            </span>
          </label>
        ))}
        <Link href="/ai-replies" className="inline-block text-sm underline underline-offset-2">
          See the AI&apos;s emails
        </Link>
      </section>

      <Button onClick={save} disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </Button>

      <section className="space-y-2 rounded-lg border bg-card p-5">
        <h2 className="text-sm font-medium">Status</h2>
        <p className="text-sm text-muted-foreground">
          {waiting} lead{waiting === 1 ? "" : "s"} still waiting for a first email in this campaign. Sent in the latest
          runs today: {sentRecent}.{due !== null && ` Follow-ups due now: ${due}.`}
        </p>
        {runs.length === 0 ? (
          <p className="text-xs text-muted-foreground">No automatic run yet.</p>
        ) : (
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-muted-foreground">
                <th className="py-1">Date</th>
                <th>Local time</th>
                <th>Timezone</th>
                <th>Email</th>
                <th>Sent</th>
                <th>Failed</th>
              </tr>
            </thead>
            <tbody>
              {runs.map((r, i) => (
                <tr key={i} className="border-t" title={r.note ?? ""}>
                  <td className="py-1">{r.run_date}</td>
                  <td>{hourLabel(r.slot_hour)}</td>
                  <td>{r.tz.replace("America/", "").replace("Pacific/", "")}</td>
                  <td>{r.kind === "follow_up" ? "Follow-up" : "First"}</td>
                  <td>{r.sent}/{r.planned}</td>
                  <td>{r.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}
