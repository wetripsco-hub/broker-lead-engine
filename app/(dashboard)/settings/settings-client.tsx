"use client"

import { useState, useTransition } from "react"
import { Button } from "@/components/ui/button"
import { toast } from "sonner"
import Link from "next/link"
import { updateAgentName, setCallbackPhone } from "./actions"
import { setAnnounceRecording } from "./knowledge/actions"

interface Agent {
  id: string
  name: string
  user_id: string
  commission_rate: number | null
}

interface SettingsClientProps {
  myAgent: Agent | null
  myEmail: string
  myRole: string
  allAgents: Agent[] | null // admin only
  announceRecording: boolean
  callbackPhone: string
}

export function SettingsClient({ myAgent, myEmail, myRole, allAgents, announceRecording, callbackPhone }: SettingsClientProps) {
  const [announce, setAnnounce] = useState(announceRecording)
  const [phone, setPhone] = useState(callbackPhone)
  const [phoneSaved, setPhoneSaved] = useState(callbackPhone)
  const [phonePending, startPhone] = useTransition()
  const [name, setName] = useState(myAgent?.name ?? "")
  const [isPending, startTransition] = useTransition()
  const dirty = name.trim() !== (myAgent?.name ?? "")

  function handleSave() {
    startTransition(async () => {
      const { error } = await updateAgentName(name)
      if (error) toast.error(error)
      else toast.success("Name updated")
    })
  }

  return (
    <div className="p-3 sm:p-6 max-w-2xl mx-auto space-y-8">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>
        <p className="text-sm text-muted-foreground mt-1">Account and profile</p>
      </div>

      {/* Profile */}
      <section className="rounded-lg border bg-card p-5 space-y-4">
        <h2 className="text-sm font-semibold">Your profile</h2>

        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Email</label>
          <p className="text-sm">{myEmail}</p>
        </div>

        <div className="space-y-1">
          <label className="text-xs text-muted-foreground">Role</label>
          <p className="text-sm capitalize">{myRole}</p>
        </div>

        {myAgent ? (
          <div className="space-y-1.5">
            <label className="text-xs text-muted-foreground" htmlFor="agent-name">
              Display name
            </label>
            <div className="flex gap-2">
              <input
                id="agent-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="flex-1 h-8 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
              />
              <Button
                size="sm"
                onClick={handleSave}
                disabled={!dirty || isPending}
              >
                {isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground italic">
            No agent record linked to this account. Ask an admin to create one.
          </p>
        )}
      </section>

      {/* Admin: all agents */}
      {allAgents && (
        <section className="rounded-lg border bg-card">
          <div className="px-5 py-4 border-b">
            <h2 className="text-sm font-semibold">All agents</h2>
            <p className="text-xs text-muted-foreground mt-0.5">Visible to admins only</p>
          </div>
          {allAgents.length === 0 ? (
            <p className="px-5 py-4 text-sm text-muted-foreground">No agents yet.</p>
          ) : (
            <ul className="divide-y">
              {allAgents.map((a) => (
                <li key={a.id} className="flex items-center justify-between px-5 py-3 text-sm">
                  <div>
                    <p className="font-medium">{a.name}</p>
                    <p className="text-xs text-muted-foreground font-mono">{a.user_id}</p>
                  </div>
                  {a.commission_rate != null && (
                    <span className="text-xs text-muted-foreground">
                      {(a.commission_rate * 100).toFixed(1)}% commission
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {/* Call script: the number callers leave */}
      <section className="rounded-lg border bg-card p-5 space-y-3">
        <h2 className="text-sm font-semibold">Call script</h2>
        <div className="space-y-1.5">
          <label className="text-xs text-muted-foreground" htmlFor="callback-phone">
            Callback number
          </label>
          <div className="flex gap-2">
            <input
              id="callback-phone"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+1 214 555 0100"
              className="flex-1 h-8 rounded-md border border-input bg-transparent px-3 text-sm outline-none focus:ring-2 focus:ring-ring"
            />
            <Button
              size="sm"
              disabled={phonePending || phone.trim() === phoneSaved}
              onClick={() =>
                startPhone(async () => {
                  const r = await setCallbackPhone(phone)
                  if (r.error) toast.error(r.error)
                  else {
                    setPhone(r.saved ?? "")
                    setPhoneSaved(r.saved ?? "")
                    toast.success(r.saved ? "Callback number saved" : "Callback number cleared")
                  }
                })
              }
            >
              {phonePending ? "Saving…" : "Save"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            Used where the call script says [number] or [Phone] (voicemail and email). Everyone sees it filled in
            on the call screen.
          </p>
        </div>
      </section>

      {/* Calls & Copilot */}
      <section className="rounded-lg border bg-card p-5 space-y-4">
        <h2 className="text-sm font-semibold">Calls &amp; Sales Copilot</h2>
        <label className="flex cursor-pointer items-start gap-3">
          <input
            type="checkbox"
            checked={announce}
            onChange={(e) => {
              const next = e.target.checked
              setAnnounce(next)
              setAnnounceRecording(next).then(({ error }) => {
                if (error) {
                  setAnnounce(!next)
                  toast.error(error)
                } else toast.success(next ? "Reminder on" : "Reminder off")
              })
            }}
            className="mt-0.5 size-4"
          />
          <span className="text-sm">
            Announce recording/transcription at call start
            <span className="mt-0.5 block text-xs text-muted-foreground">
              Agents see a reminder to say &ldquo;This call may be recorded and transcribed for quality purposes.&rdquo;
            </span>
          </span>
        </label>
        <p className="text-xs text-muted-foreground">
          When an agent turns Copilot on, the call&apos;s speech is sent to Deepgram for transcription and the
          transcript to the configured LLM provider for suggestions. It is off by default on every call.
        </p>
        <Link href="/settings/knowledge" className="inline-block text-sm underline underline-offset-2">
          Edit knowledge base
        </Link>
        <Link href="/settings/ai-calling" className="ml-4 inline-block text-sm underline underline-offset-2">
          AI calling settings
        </Link>
        <Link href="/settings/auto-email" className="ml-4 inline-block text-sm underline underline-offset-2">
          Auto email
        </Link>
      </section>

      {/* Integrations status */}
      <section className="rounded-lg border bg-card p-5 space-y-3">
        <h2 className="text-sm font-semibold">Integrations</h2>
        {[
          { label: "Supabase", env: "NEXT_PUBLIC_SUPABASE_URL", always: true },
          { label: "Resend (email)", env: "RESEND_API_KEY" },
          { label: "Telnyx (voice + SMS)", env: "TELNYX_API_KEY" },
        ].map(({ label }) => (
          <div key={label} className="flex items-center justify-between text-sm">
            <span>{label}</span>
            <span className="text-xs text-muted-foreground">configured via .env</span>
          </div>
        ))}
      </section>
    </div>
  )
}
