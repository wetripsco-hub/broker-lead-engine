"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { stopCalls } from "./actions"

export function AddNumberForm() {
  const router = useRouter()
  const [phone, setPhone] = useState("")
  const [reason, setReason] = useState("")
  const [pending, start] = useTransition()

  function submit(e: React.FormEvent) {
    e.preventDefault()
    start(async () => {
      const r = await stopCalls({ phone, reason })
      if (r.error) toast.error(r.error)
      else {
        toast.success(r.leads ? `Blocked. ${r.leads} lead${r.leads === 1 ? "" : "s"} marked.` : "Number blocked")
        setPhone("")
        setReason("")
        router.refresh()
      }
    })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row">
      <Input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Phone number" inputMode="tel" aria-label="Phone number" className="h-9 text-sm sm:max-w-52" />
      <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" aria-label="Reason" className="h-9 text-sm" />
      <Button type="submit" size="sm" className="h-9" disabled={pending || phone.trim().length < 7}>
        {pending ? "Adding…" : "Block number"}
      </Button>
    </form>
  )
}
