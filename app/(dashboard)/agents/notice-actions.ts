"use server"

import { revalidatePath } from "next/cache"
import { adminDbOrNull } from "@/lib/earnings-admin"
import { validateNotice, type NoticeInput } from "@/lib/notices"
import { sectionItemIds } from "@/lib/practice/units"

type Result = { error: string | null }

function refresh() {
  revalidatePath("/agents")
  revalidatePath("/", "layout")
}

/** Sends a notice to one agent. Admin only (checked in the database). */
export async function sendNotice(agentId: string, input: NoticeInput): Promise<Result> {
  const admin = await adminDbOrNull()
  if (!admin) return { error: "Admin access required" }

  const v = validateNotice(input, Object.keys(sectionItemIds()))
  if (!v.ok) return { error: v.error }

  const { data: agent } = await (admin.from("agents") as any).select("id").eq("id", agentId).maybeSingle()
  if (!agent) return { error: "Agent not found" }

  const { error } = await (admin.from("agent_notices") as any).insert({ agent_id: agentId, ...v.row })
  if (error) return { error: /agent_notices/.test(error.message) ? "Notices are not set up in the database yet." : error.message }
  refresh()
  return { error: null }
}

/** Withdraws a notice: it disappears from the agent's screen and any call stop from it ends. */
export async function endNotice(noticeId: string): Promise<Result> {
  const admin = await adminDbOrNull()
  if (!admin) return { error: "Admin access required" }
  const { error } = await (admin.from("agent_notices") as any)
    .update({ ended_at: new Date().toISOString() })
    .eq("id", noticeId)
    .is("ended_at", null)
  if (error) return { error: error.message }
  refresh()
  return { error: null }
}

/** Switches calls back on early but keeps the notice showing. */
export async function liftCallStop(noticeId: string): Promise<Result> {
  const admin = await adminDbOrNull()
  if (!admin) return { error: "Admin access required" }
  const { error } = await (admin.from("agent_notices") as any)
    .update({ block_lifted_at: new Date().toISOString() })
    .eq("id", noticeId)
    .is("block_lifted_at", null)
  if (error) return { error: error.message }
  refresh()
  return { error: null }
}

export async function saveNoticeTemplate(name: string, title: string, message: string): Promise<Result> {
  const admin = await adminDbOrNull()
  if (!admin) return { error: "Admin access required" }
  const n = (name ?? "").trim().slice(0, 60)
  const t = (title ?? "").trim().slice(0, 80)
  const m = (message ?? "").trim().slice(0, 1000)
  if (!n || !m) return { error: "Give the template a name and a message" }
  const { error } = await (admin.from("notice_templates") as any).upsert({ name: n, title: t || n, message: m }, { onConflict: "name" })
  if (error) return { error: error.message }
  revalidatePath("/agents")
  return { error: null }
}

export async function deleteNoticeTemplate(id: string): Promise<Result> {
  const admin = await adminDbOrNull()
  if (!admin) return { error: "Admin access required" }
  const { error } = await (admin.from("notice_templates") as any).delete().eq("id", id)
  if (error) return { error: error.message }
  revalidatePath("/agents")
  return { error: null }
}
