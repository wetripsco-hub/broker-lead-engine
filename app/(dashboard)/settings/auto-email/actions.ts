"use server"

import { revalidatePath } from "next/cache"
import { createClient } from "@/lib/supabase/server"
import { AUTO_EMAIL_KEY, normalizeSettings, type AutoEmailSettings } from "@/lib/auto-email"

export async function saveAutoEmailSettings(input: AutoEmailSettings): Promise<{ error?: string }> {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (user?.app_metadata?.role !== "admin") return { error: "admin only" }

  const s = normalizeSettings(input)
  if (s.enabled && !s.templateId) return { error: "Choose an email template first" }
  if (s.enabled && !s.senderAgentId) return { error: "Choose a default sender for leads that have no agent" }
  if (s.perSlot > 50) return { error: "Per slot can be at most 50" }

  const { error } = (await (supabase.from("app_settings") as any).upsert({
    key: AUTO_EMAIL_KEY,
    value: s,
    updated_at: new Date().toISOString(),
  })) as { error: { message: string } | null }
  if (error) return { error: error.message }

  revalidatePath("/settings/auto-email")
  return {}
}
