// A campaign of another brand has its own call script, written on the Campaigns page. The admin's
// live screen, the AI and the audit then use only that script, never the LoadLinkers lines.
//
//   ## Company
//   Example Brand
//   ## Opener
//   Hi [Name], this is [First Name] with Example Brand, on a recorded line.
//   Ask: Is now a bad time?
//   ## Price
//   ...
//
// A heading with the name of a ready answer (see instant.ts) fills that answer; "Facts" is for the
// AI only; every other heading is a step button, in the order written.
import { fillText, type ScriptVars } from "@/lib/call-script/fill"
import { answerFor, type LiveVars, type ReadyLine } from "./instant"

export interface Campaign {
  name: string
  script: string
}

interface Section {
  title: string
  say: string
  ask: string
}

export function scriptSections(script: string): Section[] {
  return script
    .split(/^##[ \t]*/m)
    .slice(1)
    .map((part) => {
      const [title, ...rest] = part.split(/\r?\n/)
      const lines = rest.map((l) => l.trim()).filter(Boolean)
      const ask = lines.find((l) => /^ask:/i.test(l))
      return { title: title.trim(), say: lines.filter((l) => l !== ask).join(" "), ask: ask?.replace(/^ask:\s*/i, "") ?? "" }
    })
    .filter((s) => s.title && (s.say || s.ask))
}

/** The brand as it is spoken: the script's "Company" part, or the campaign's name. */
export const brandOf = (c: Campaign) => scriptSections(c.script).find((s) => /^company$/i.test(s.title))?.say || c.name

export function campaignLines(c: Campaign, v: LiveVars): { instants: ReadyLine[]; steps: ReadyLine[] } {
  const vars: ScriptVars = { name: v.contact, firstName: v.me, fullName: v.me, phone: v.phone, day: "", time: "" }
  const text = (s: string) => fillText(v.contact ? s : s.replace(/\s*\[Name\]/g, ""), vars)
  const brand = brandOf(c)
  // These fit any company, so they are there even when the script does not have them.
  const lines = new Map(["remove", "unclear", "busy", "email"].map((id) => [id, answerFor(id, v, brand)!]))
  const steps: ReadyLine[] = []
  for (const s of scriptSections(c.script)) {
    if (/^(company|facts)$/i.test(s.title)) continue
    const known = answerFor(s.title, v, brand)
    const line = { say: text(s.say || s.ask), ask: s.say ? text(s.ask) : "" }
    if (known) lines.set(known.id, { ...known, ...line })
    else steps.push({ id: s.title, label: s.title, ...line, means: { en: "", ur: "" } })
  }
  if (!steps.length) {
    steps.push({
      id: "none",
      label: "No script yet",
      say: `There is no call script for ${brand || "this campaign"} yet.`,
      ask: "Write it on the Campaigns page, under Call script.",
      means: { en: "", ur: "" },
    })
  }
  return { instants: [...lines.values()], steps }
}

/** The lead's campaign when it is another brand; null for LoadLinkers. Read as the signed-in user. */
export async function loadCampaign(supabase: unknown, leadId: string): Promise<Campaign | null> {
  const { data } = await (supabase as any).from("leads").select("campaigns ( name, script, is_default )").eq("id", leadId).maybeSingle()
  const c = (data as { campaigns: { name: string; script: string | null; is_default: boolean } | null } | null)?.campaigns
  return c && !c.is_default ? { name: c.name, script: c.script?.trim() ?? "" } : null
}
