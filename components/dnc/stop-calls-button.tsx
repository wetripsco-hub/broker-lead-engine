"use client"

import { useTransition } from "react"
import { useRouter } from "next/navigation"
import { PhoneCall, PhoneOff } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { allowCalls, stopCalls } from "@/app/(dashboard)/do-not-call/actions"

/** Admin: one click to stop (or allow again) calls to a lead or number. */
export function StopCallsButton({ leadId, phone, stopped, name }: { leadId?: string; phone?: string; stopped: boolean; name: string }) {
  const router = useRouter()
  const [pending, start] = useTransition()

  function run() {
    const question = stopped
      ? `Allow calls to ${name} again?`
      : `Stop all calls to ${name}? No agent will be able to call or text this number.`
    if (!window.confirm(question)) return
    start(async () => {
      const r = stopped ? await allowCalls({ leadId, phone }) : await stopCalls({ leadId, phone })
      if (r.error) toast.error(r.error)
      else {
        toast.success(stopped ? "Calls allowed again" : "Added to the Do Not Call list")
        router.refresh()
      }
    })
  }

  return (
    <Button type="button" size="sm" variant={stopped ? "outline" : "destructive"} className="gap-1.5" onClick={run} disabled={pending}>
      {stopped ? <PhoneCall className="size-3.5" /> : <PhoneOff className="size-3.5" />}
      {pending ? "Saving…" : stopped ? "Allow calls" : "Stop calls"}
    </Button>
  )
}
