"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { createCampaign } from "./actions"

export function NewCampaignForm() {
  const router = useRouter()
  const [name, setName] = useState("")
  const [pending, start] = useTransition()

  function submit(e: React.FormEvent) {
    e.preventDefault()
    start(async () => {
      const r = await createCampaign(name)
      if (r.error) toast.error(r.error)
      else {
        toast.success("Campaign created")
        setName("")
        router.refresh()
      }
    })
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row">
      <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="New campaign name, e.g. Propane Linkers" aria-label="Campaign name" maxLength={60} className="h-9 text-sm" />
      <Button type="submit" size="sm" className="h-9" disabled={pending || !name.trim()}>
        {pending ? "Adding…" : "Add campaign"}
      </Button>
    </form>
  )
}
