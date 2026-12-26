// Runs the audit and the coaching: Claude first on this computer, Gemini as the fallback.
import { auditSystemPrompt, auditUserPrompt, COACH_SYSTEM, coachUserPrompt, parseAudit, parseCoaching } from "./audit"
import type { Campaign } from "./campaign"
import { claudeAuditModel, claudeJson } from "./claude-local"
import { failureText, generateJson } from "./llm"

interface Job<T> {
  system: string
  user: string
  useClaude: boolean
  check: (raw: unknown) => T
}

export interface Answered<T> {
  value: T
  provider: "claude" | "gemini"
  /** Why Gemini answered, when Claude should have. */
  note: string | null
}

async function run<T>({ system, user, useClaude, check }: Job<T>): Promise<Answered<T>> {
  const gemini = async () => check(await generateJson<unknown>({ system, user, maxTokens: 4096, reliable: true, timeoutMs: 40_000 }))
  if (!useClaude) return { value: await gemini(), provider: "gemini", note: null }
  const { value, provider, error } = await claudeJson(
    { system, user, model: claudeAuditModel(), effort: "medium", kind: "task", timeoutMs: 75_000 },
    check,
    gemini,
  )
  return { value, provider, note: error ? failureText(error) : null }
}

export const runAudit = (p: {
  knowledge: string
  campaign: Campaign | null
  call: Parameters<typeof auditUserPrompt>[0]
  /** Today's date in the US, YYYY-MM-DD. */
  today: string
  mayText: boolean
  doNotCall: boolean
  useClaude: boolean
}) =>
  run({
    system: auditSystemPrompt(p.knowledge, p.campaign),
    user: auditUserPrompt(p.call),
    useClaude: p.useClaude,
    check: (raw) => parseAudit(raw, { transcript: p.call.transcript, today: p.today, mayText: p.mayText, doNotCall: p.doNotCall }),
  })

export const runCoaching = (items: Parameters<typeof coachUserPrompt>[0], useClaude: boolean) =>
  run({ system: COACH_SYSTEM, user: coachUserPrompt(items), useClaude, check: parseCoaching })
