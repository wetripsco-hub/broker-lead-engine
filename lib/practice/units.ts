// What an agent can practise: the lines the CALLER says in each script part (from lib/call-script/script.ts).
// Text-message and email parts are not spoken, so they are left out. Placeholders get example values.

import { CALL_SCRIPT } from "@/lib/call-script/script"
import { fillText, type ScriptVars } from "@/lib/call-script/fill"

/** Script sections that are written (not spoken). */
const NOT_SPOKEN = new Set(["text", "email"])

export interface PracticeItem {
  id: string
  title: string
  /** The lines the agent reads aloud, placeholders filled. */
  lines: string[]
}

export interface PracticeSection {
  id: string
  title: string
  items: PracticeItem[]
}

export function exampleVars(agentName: string | null): ScriptVars {
  const clean = (agentName ?? "").trim()
  const looksLikeEmail = clean.includes("@")
  const full = clean && !looksLikeEmail ? clean : "Alex Morgan"
  return {
    name: "John",
    firstName: full.split(/\s+/)[0],
    fullName: full,
    phone: "(214) 555-0123",
    day: "Tuesday",
    time: "3 o'clock",
  }
}

export function practiceSections(agentName: string | null = null): PracticeSection[] {
  const vars = exampleVars(agentName)
  const out: PracticeSection[] = []
  for (const section of CALL_SCRIPT) {
    if (NOT_SPOKEN.has(section.id)) continue
    const items: PracticeItem[] = []
    for (const item of section.items) {
      const lines = item.lines.filter((l) => l.kind === "say").map((l) => fillText(l.text, vars).replace(/\[plan\]/g, "Growth"))
      if (lines.length) items.push({ id: item.id, title: item.title, lines })
    }
    if (items.length) out.push({ id: section.id, title: section.title, items })
  }
  return out
}

/** section id → ids of its practice items (what a training stop needs passed). */
export function sectionItemIds(): Record<string, string[]> {
  const map: Record<string, string[]> = {}
  for (const s of practiceSections()) map[s.id] = s.items.map((i) => i.id)
  return map
}

export function findItem(itemId: string, agentName: string | null = null): { section: PracticeSection; item: PracticeItem } | null {
  for (const section of practiceSections(agentName)) {
    const item = section.items.find((i) => i.id === itemId)
    if (item) return { section, item }
  }
  return null
}
