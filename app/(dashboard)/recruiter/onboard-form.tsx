"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Mail, RefreshCw } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { generatePassword, loginIdFor, DEFAULT_LEADS, MAX_LEADS } from "@/lib/agent-onboarding"
import type { AgreementRow } from "@/lib/agreement/format"
import { onboardAgentFromAgreement, type OnboardResult } from "./agreements-actions"

/** From a signed agreement: create the agent ID, assign starting leads and email the login. */
export function OnboardForm({ row, onClose, onDone }: { row: AgreementRow; onClose: () => void; onDone?: () => void }) {
  const router = useRouter()
  const [leads, setLeads] = useState(String(DEFAULT_LEADS))
  const [password, setPassword] = useState(() => generatePassword())
  const [result, setResult] = useState<OnboardResult | null>(null)
  const [pending, start] = useTransition()

  function submit() {
    const n = Number(leads)
    start(async () => {
      const r = await onboardAgentFromAgreement(row.id, n, password)
      if (r.error) {
        toast.error(r.error)
        return
      }
      setResult(r)
      if (r.emailed) toast.success("Account created and login emailed")
      else toast.error("Account created, but the email failed. Send the details by hand.")
      onDone?.()
      router.refresh()
    })
  }

  if (result) {
    return (
      <div className="space-y-1.5 text-sm">
        <p className="font-medium">{result.emailed ? "Account created and login emailed." : "Account created. The email did NOT go out."}</p>
        {result.emailError && <p className="text-xs text-destructive">{result.emailError}</p>}
        <p className="text-xs text-muted-foreground">Send these by hand if needed:</p>
        <p className="select-all break-all font-mono text-xs">
          {result.loginId} / {result.password}
        </p>
        <div className="flex items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {result.leadsAssigned} lead{result.leadsAssigned === 1 ? "" : "s"} assigned.
          </p>
          <Button type="button" variant="ghost" size="sm" onClick={onClose}>
            Close
          </Button>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <div className="text-xs text-muted-foreground">
        Login ID <span className="font-mono text-foreground">{loginIdFor(row.email)}</span> · the login goes to <span className="break-all font-mono text-foreground">{row.email}</span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <label htmlFor="ob-leads" className="text-xs text-muted-foreground">
            Random leads to assign (0 to {MAX_LEADS})
          </label>
          <Input id="ob-leads" type="number" min={0} max={MAX_LEADS} value={leads} onChange={(e) => setLeads(e.target.value)} className="h-9 text-sm" />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="ob-pw" className="text-xs text-muted-foreground">
            Temporary password
          </label>
          <div className="flex gap-1.5">
            <Input id="ob-pw" value={password} onChange={(e) => setPassword(e.target.value.replace(/\s/g, ""))} className="h-9 font-mono text-sm" />
            <Button type="button" variant="outline" size="sm" className="h-9 px-2.5" onClick={() => setPassword(generatePassword())} title="New random password">
              <RefreshCw className="size-3.5" />
            </Button>
          </div>
        </div>
      </div>
      <p className="text-[11px] text-muted-foreground">
        Creates the agent account, gives them that many random unassigned leads, and emails the login from info@loadlinkers.co. Use a different password for each agent.
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={pending}>
          Cancel
        </Button>
        <Button type="button" size="sm" className="gap-1.5" onClick={submit} disabled={pending || password.length < 8 || leads.trim() === ""}>
          <Mail className="size-3.5" />
          {pending ? "Creating…" : "Create account and email login"}
        </Button>
      </div>
    </div>
  )
}
