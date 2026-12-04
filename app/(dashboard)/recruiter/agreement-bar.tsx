"use client"

import { useState, useTransition } from "react"
import Link from "next/link"
import { CheckCircle2, Clock, ExternalLink, FileSignature, Mail, UserPlus, XCircle } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Textarea } from "@/components/ui/textarea"
import { cn } from "@/lib/utils"
import { renderTemplate } from "@/lib/recruiter/template"
import { formatPkt, type AgreementRow } from "@/lib/agreement/format"
import { agreementState, ASK_WHY_BODY, DEFAULT_INVITE_BODY, inviteLink, INVITE_TEMPLATE_NAME, withInviteLink, type RecruitAgreementState } from "@/lib/agreement/recruit"
import { sendAgreementInvite } from "./agreements-actions"
import { OnboardForm } from "./onboard-form"
import type { Recruit, RecruitTemplate } from "./types"

const LOOK: Record<RecruitAgreementState, { headline: string; tone: string; icon: typeof Clock }> = {
  none: { headline: "Agreement not sent yet.", tone: "bg-card", icon: FileSignature },
  not_signed: { headline: "Agreement sent. Not signed yet.", tone: "bg-amber-50 dark:bg-amber-950/30", icon: Clock },
  declined: { headline: "Not signed: they said no for now.", tone: "bg-red-50 dark:bg-red-950/30", icon: XCircle },
  signed: { headline: "Agreement signed. Create the agent ID and send it.", tone: "bg-emerald-50 dark:bg-emerald-950/30", icon: CheckCircle2 },
  account_created: { headline: "Agreement signed and agent ID created.", tone: "bg-emerald-50 dark:bg-emerald-950/30", icon: CheckCircle2 },
  rejected: { headline: "You rejected this signature.", tone: "bg-muted/50", icon: XCircle },
}

/**
 * The agreement step, on top of the recruit's conversation: send it, see whether
 * it is signed, ask why not, and create the agent ID once it is.
 */
export function AgreementBar({
  recruit,
  row,
  templates,
  smtpReady,
  onChanged,
  onAskWhy,
  onManualHire,
}: {
  recruit: Recruit
  row: AgreementRow | null
  templates: RecruitTemplate[]
  smtpReady: boolean
  onChanged: () => void
  onAskWhy: (text: string) => void
  onManualHire: () => void
}) {
  const state = agreementState(recruit, row)
  const [compose, setCompose] = useState<string | null>(null)
  const [onboarding, setOnboarding] = useState(false)
  const [sending, start] = useTransition()
  const signed = state === "signed" || state === "account_created"
  const waiting = state === "not_signed" || state === "declined"
  const { headline, tone, icon: Icon } = LOOK[state]

  function openCompose() {
    const custom = templates.find((t) => t.name.trim().toLowerCase() === INVITE_TEMPLATE_NAME)
    setCompose(renderTemplate(custom?.body || DEFAULT_INVITE_BODY, recruit))
  }

  function send() {
    if (compose === null) return
    start(async () => {
      const r = await sendAgreementInvite(recruit.id, compose)
      if (r.error) toast.error(r.error)
      else {
        toast.success("Agreement email sent")
        setCompose(null)
        onChanged()
      }
    })
  }

  function askWhy() {
    const text = renderTemplate(ASK_WHY_BODY, recruit)
    onAskWhy(recruit.agreement_token ? withInviteLink(text, inviteLink(recruit.agreement_token)) : text)
  }

  const detail = row
    ? `${row.full_name} · ${row.reference} · signed ${formatPkt(row.signed_at)}${row.email.toLowerCase() !== recruit.email ? ` · with ${row.email}` : ""}`
    : recruit.agreement_sent_at
      ? `Sent ${formatPkt(recruit.agreement_sent_at)}`
      : "Send it when you are happy with their video."

  return (
    <div className={cn("max-h-[55%] shrink-0 space-y-3 overflow-y-auto border-b px-4 py-3", tone)}>
      <div className="flex flex-wrap items-center gap-2">
        <Icon className="size-4 shrink-0" />
        <div className="mr-auto min-w-0">
          <p className="text-sm font-medium">{headline}</p>
          <p className="break-words text-xs text-muted-foreground">{detail}</p>
        </div>
        {row && (
          <Link href={`/signed-agreement/${row.id}`} target="_blank" rel="noopener" className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-background px-3 text-xs font-medium hover:bg-muted">
            <ExternalLink className="size-3.5" /> View
          </Link>
        )}
        {state === "signed" && !onboarding && (
          <Button size="sm" className="gap-1.5" onClick={() => setOnboarding(true)}>
            <Mail className="size-3.5" /> Create agent ID and send
          </Button>
        )}
        {waiting && (
          <Button size="sm" variant="outline" onClick={askWhy}>
            Ask why / remind
          </Button>
        )}
        {!signed && compose === null && (
          <Button size="sm" variant={state === "none" ? "default" : "outline"} className="gap-1.5" onClick={openCompose} disabled={!smtpReady}>
            <FileSignature className="size-3.5" /> {state === "none" ? "Send agreement" : "Send again"}
          </Button>
        )}
        {!signed && !recruit.agent_id && (
          <Button size="sm" variant="ghost" className="gap-1.5 text-muted-foreground" onClick={onManualHire} title="Create an account without a signed agreement">
            <UserPlus className="size-3.5" /> Create account by hand
          </Button>
        )}
      </div>

      {state === "declined" && recruit.agreement_decline_reason && (
        <div className="rounded-md border bg-background px-3 py-2 text-sm">
          <p className="text-xs text-muted-foreground">Their reason</p>
          <p className="whitespace-pre-wrap break-words">{recruit.agreement_decline_reason}</p>
        </div>
      )}

      {compose !== null && !signed && (
        <div className="space-y-2 rounded-md border bg-background p-3">
          <Textarea value={compose} onChange={(e) => setCompose(e.target.value)} rows={8} className="text-sm" aria-label="Agreement email" />
          <p className="text-[11px] text-muted-foreground">
            <span className="font-mono">{"{{agreement_link}}"}</span> becomes their personal signing link. Sent in this email thread.
          </p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setCompose(null)} disabled={sending}>
              Cancel
            </Button>
            <Button size="sm" onClick={send} disabled={sending || !compose.trim()}>
              {sending ? "Sending…" : "Send agreement"}
            </Button>
          </div>
        </div>
      )}

      {onboarding && row && (
        <div className="rounded-md border bg-background p-3">
          <OnboardForm row={row} onClose={() => setOnboarding(false)} onDone={onChanged} />
        </div>
      )}
    </div>
  )
}
