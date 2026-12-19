"use client"

import { useRef, useState, useTransition } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import type { Campaign } from "@/lib/campaigns"
import { deleteCampaign, updateCampaign } from "./actions"

interface ImportResult {
  error: string | null
  campaign?: string
  rowsInFile?: number
  ready?: number
  duplicatesInFile?: number
  alreadyInCampaign?: number
  onDnc?: number
  invalid?: number
  invalidSample?: Array<{ line: number; company: string; reason: string }>
  withoutPhone?: number
  imported?: number
  assigned?: number
}

export function CampaignCard({
  campaign,
  total,
  unassigned,
  agents,
  effectiveNumber,
}: {
  campaign: Campaign
  total: number
  unassigned: number
  agents: Array<{ id: string; name: string }>
  /** The number calls actually go out from now (own number, or the company default). */
  effectiveNumber: string
}) {
  const router = useRouter()
  const [name, setName] = useState(campaign.name)
  const [number, setNumber] = useState(campaign.caller_number ?? "")
  const [script, setScript] = useState(campaign.script ?? "")
  const [pending, start] = useTransition()

  const fileRef = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [agentId, setAgentId] = useState("")
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [importedDone, setImportedDone] = useState(false)

  function save(e: React.FormEvent) {
    e.preventDefault()
    start(async () => {
      const r = await updateCampaign(campaign.id, { name, callerNumber: number, script })
      if (r.error) toast.error(r.error)
      else {
        toast.success("Saved")
        router.refresh()
      }
    })
  }

  function remove() {
    if (!window.confirm(`Delete the campaign "${campaign.name}"?`)) return
    start(async () => {
      const r = await deleteCampaign(campaign.id)
      if (r.error) toast.error(r.error)
      else {
        toast.success("Campaign deleted")
        router.refresh()
      }
    })
  }

  async function send(mode: "preview" | "import") {
    if (!file) return
    setBusy(true)
    try {
      const fd = new FormData()
      fd.set("file", file)
      fd.set("campaignId", campaign.id)
      fd.set("mode", mode)
      if (agentId) fd.set("agentId", agentId)
      const res = await fetch("/api/campaigns/import", { method: "POST", body: fd })
      const json = (await res.json()) as ImportResult
      setResult(json)
      if (json.error) toast.error(json.error)
      else if (mode === "import") {
        setImportedDone(true)
        toast.success(`${json.imported ?? 0} leads added`)
        setFile(null)
        if (fileRef.current) fileRef.current.value = ""
        router.refresh()
      }
    } catch {
      toast.error("Upload failed. Try again.")
    } finally {
      setBusy(false)
    }
  }

  const dirty = name !== campaign.name || number !== (campaign.caller_number ?? "") || script !== (campaign.script ?? "")

  return (
    <section className="space-y-4 rounded-lg border bg-card p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">
            {campaign.name}
            {campaign.is_default && <span className="ml-2 rounded-full bg-muted px-2 py-0.5 text-xs font-normal text-muted-foreground">main</span>}
          </h2>
          <p className="text-sm text-muted-foreground">
            {total.toLocaleString()} lead{total === 1 ? "" : "s"}, {unassigned.toLocaleString()} not assigned
          </p>
        </div>
        <Link href={`/leads?campaign=${campaign.id}`} className="text-sm text-blue-600 underline-offset-2 hover:underline dark:text-blue-400">
          Open these leads (assign to agents)
        </Link>
      </header>

      <form onSubmit={save} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="space-y-1 text-xs font-medium text-muted-foreground">
            Campaign name
            <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="h-9 text-sm font-normal" />
          </label>
          <label className="space-y-1 text-xs font-medium text-muted-foreground">
            Calling and texting number
            <Input
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              placeholder={effectiveNumber ? `Now using ${effectiveNumber}` : "e.g. +1 555 123 4567"}
              inputMode="tel"
              className="h-9 text-sm font-normal"
            />
          </label>
        </div>
        <p className="text-xs text-muted-foreground">
          Leave the number empty to use the company number{effectiveNumber ? ` (${effectiveNumber})` : ""}. To use a new number: buy it in
          Telnyx, add it to your calling connection and messaging profile, then type it here. Calls and texts for this campaign&apos;s leads
          will go out from it.
        </p>
        <label className="block space-y-1 text-xs font-medium text-muted-foreground">
          Call script
          <Textarea
            value={script}
            onChange={(e) => setScript(e.target.value)}
            rows={campaign.is_default ? 3 : 10}
            placeholder={
              campaign.is_default
                ? "Empty = the built-in Loadlinkers script (step by step). Write text here only to replace it."
                : "Write what agents should say. Leave a blank line between parts. You can use [Name], [First Name], [Full Name] and [Phone]."
            }
            className="text-sm font-normal"
          />
        </label>
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" disabled={pending || !dirty || !name.trim()}>
            {pending ? "Saving…" : "Save"}
          </Button>
          {!campaign.is_default && (
            <Button type="button" size="sm" variant="ghost" className="text-red-600" onClick={remove} disabled={pending}>
              Delete campaign
            </Button>
          )}
        </div>
      </form>

      <div className="space-y-3 border-t pt-4">
        <h3 className="text-sm font-semibold">Add leads from a file</h3>
        <p className="text-xs text-muted-foreground">
          A .csv or .xlsx file with a row per company and these headers in the first row: <b>company name</b>, <b>email</b>, <b>phone</b>.
          Nothing is added until you press Add leads.
        </p>
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <input
            ref={fileRef}
            type="file"
            accept=".csv,.xlsx"
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null)
              setResult(null)
              setImportedDone(false)
            }}
            className="text-sm file:mr-2 file:rounded-md file:border file:bg-muted file:px-2.5 file:py-1.5 file:text-xs"
          />
          <select
            value={agentId}
            onChange={(e) => setAgentId(e.target.value)}
            aria-label="Assign the new leads to"
            className="h-9 rounded-md border border-input bg-transparent px-2 text-sm outline-none focus:ring-2 focus:ring-ring"
          >
            <option value="">Do not assign yet</option>
            {agents.map((a) => (
              <option key={a.id} value={a.id}>
                Assign all to {a.name}
              </option>
            ))}
          </select>
          <Button type="button" size="sm" variant="outline" disabled={!file || busy} onClick={() => send("preview")}>
            {busy ? "Working…" : "Check file"}
          </Button>
        </div>

        {result && !result.error && (
          <div className="space-y-2 rounded-md bg-muted/50 p-3 text-sm">
            {importedDone ? (
              <p className="font-medium text-green-700 dark:text-green-400">
                Done: {result.imported} lead{result.imported === 1 ? "" : "s"} added to {result.campaign}
                {agentId ? ` and assigned` : ""}.
              </p>
            ) : (
              <>
                <p>
                  <b>{result.ready}</b> new lead{result.ready === 1 ? "" : "s"} ready to add to {result.campaign} (file has {result.rowsInFile} rows).
                </p>
                <ul className="list-disc pl-5 text-xs text-muted-foreground">
                  {!!result.alreadyInCampaign && <li>{result.alreadyInCampaign} already in this campaign (skipped)</li>}
                  {!!result.duplicatesInFile && <li>{result.duplicatesInFile} repeated in the file (skipped)</li>}
                  {!!result.onDnc && <li>{result.onDnc} on the Do Not Call list (skipped)</li>}
                  {!!result.invalid && <li>{result.invalid} rows with a problem (skipped)</li>}
                  {!!result.withoutPhone && <li>{result.withoutPhone} have an email but no valid phone (they cannot be called)</li>}
                </ul>
                {!!result.invalidSample?.length && (
                  <ul className="list-disc pl-5 text-xs text-muted-foreground">
                    {result.invalidSample.map((r) => (
                      <li key={r.line}>
                        Row {r.line}
                        {r.company ? ` (${r.company})` : ""}: {r.reason}
                      </li>
                    ))}
                  </ul>
                )}
                <Button type="button" size="sm" disabled={busy || !result.ready} onClick={() => send("import")}>
                  {busy ? "Adding…" : `Add ${result.ready} leads`}
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
