// Claude through the Claude Code login on this computer (no API key).
// Call only after canUseClaudeLocal() said yes. The login and its token are never
// read here: the SDK's own process uses them.
import { tmpdir } from "os"
import type { Options, Query, SDKUserMessage, WarmQuery } from "@anthropic-ai/claude-agent-sdk"
import { LlmError } from "./llm"

const MAX_PROCESSES = 2
const IDLE_MS = 5 * 60_000
const STATUS_TTL_MS = 10 * 60_000

export const SIGN_IN_TEXT = "Open a terminal, run `claude`, sign in, then try again."

/**
 * Measured on this computer, broker's words to a full line: Opus 5.6 at medium effort 1.3 to 1.6 s,
 * Sonnet 5.6 without thinking 1.2 to 1.4 s (with thinking up to 2.8 s).
 */
export function claudeLive(): Pick<ClaudeAsk, "model" | "effort" | "think"> {
  const model = process.env.CLAUDE_LIVE_MODEL || "claude-opus-5-6"
  return /opus/.test(model) ? { model, effort: "medium" } : { model, effort: "low", think: false }
}

/** The audit after a call may take longer, so it uses a stronger model than the live line. */
export const claudeAuditModel = () => process.env.CLAUDE_AUDIT_MODEL || "claude-opus-5-6"

export type ClaudeStatus =
  | { state: "signed_in"; plan: string | null }
  | { state: "signed_out" }
  | { state: "api_key" }
  | { state: "error" }

/** Each of these keeps its own started process waiting for the next question. */
type Slot = "live" | "customer"

export interface ClaudeAsk {
  system: string
  user: string
  model: string
  effort?: "low" | "medium" | "high"
  /** False = write at once, without thinking first. */
  think?: boolean
  timeoutMs: number
  /**
   * "live" answers replace each other and stop with the call; "customer" is the other person on a
   * practice call and stops with it too; a "task" (summary) runs to its end.
   */
  kind: Slot | "task"
  onText?: (full: string) => void
}

export interface ClaudeAnswer {
  text: string
  firstTextMs: number | null
  totalMs: number
}

interface Proc {
  kind: ClaudeAsk["kind"] | "status"
  close: () => void
}
interface Warm {
  key: string
  ready: Promise<WarmQuery>
  close: () => void
}
interface Pool {
  warm: Partial<Record<Slot, Warm>>
  running: Set<Proc>
  status: { value: ClaudeStatus; at: number } | null
  statusRun: Promise<ClaudeStatus> | null
  idle: ReturnType<typeof setTimeout> | null
}

// On globalThis, so a hot reload keeps the same processes instead of losing track of them.
const g = globalThis as typeof globalThis & { __claudeLocalPool?: Pool }
const pool: Pool = (g.__claudeLocalPool ??= { warm: {}, running: new Set(), status: null, statusRun: null, idle: null })

export const claudeProcessCount = () => pool.running.size + Object.keys(pool.warm).length

/**
 * Environment for the Claude process: PATH, home folder and the rest of the system
 * variables, without any key, token or password, so only the subscription login can work.
 */
export function claudeEnv(source: Record<string, string | undefined> = process.env): Record<string, string | undefined> {
  return Object.fromEntries(
    Object.entries(source).filter(
      ([k]) => k === "CLAUDE_CONFIG_DIR" || !/^(ANTHROPIC|CLAUDE|AWS_|GOOGLE_|AZURE_)|KEY|SECRET|TOKEN|PASS/i.test(k),
    ),
  )
}

type Setup = Pick<ClaudeAsk, "system" | "model" | "effort" | "think">

function options(p: Setup): Options {
  return {
    model: p.model,
    systemPrompt: p.system,
    effort: p.effort ?? "low",
    ...(p.think === false ? { thinking: { type: "disabled" as const } } : {}),
    tools: [],
    mcpServers: {},
    strictMcpConfig: true,
    settingSources: [],
    persistSession: false,
    maxTurns: 1,
    includePartialMessages: true,
    env: claudeEnv(),
    cwd: tmpdir(),
  }
}

const sdk = () => import("@anthropic-ai/claude-agent-sdk")
const keyOf = (p: Setup) => `${p.model}|${p.effort ?? "low"}|${p.think !== false}|${p.system}`

function touch() {
  if (pool.idle) clearTimeout(pool.idle)
  pool.idle = setTimeout(() => closeClaude("all"), IDLE_MS)
  pool.idle.unref?.()
}

function dropWarm(slots: Slot[] = ["live", "customer"]) {
  for (const slot of slots) {
    pool.warm[slot]?.close()
    delete pool.warm[slot]
  }
}

/** Stops the waiting processes and everything that belongs to a call; "all" also stops summaries. */
export function closeClaude(scope: "live" | "all") {
  dropWarm()
  for (const p of [...pool.running]) if (scope === "all" || p.kind === "live" || p.kind === "customer") p.close()
}

function track(kind: Proc["kind"], close: () => void): Proc {
  const proc: Proc = {
    kind,
    close: () => {
      pool.running.delete(proc)
      close()
    },
  }
  pool.running.add(proc)
  return proc
}

function startWarm(slot: Slot, p: Setup) {
  const key = keyOf(p)
  if (pool.warm[slot]?.key === key) return
  dropWarm([slot])
  if (claudeProcessCount() >= MAX_PROCESSES) return
  let closed = false
  const ready = sdk().then(({ startup }) => startup({ options: options(p), initializeTimeoutMs: 20_000 }))
  const warm: Warm = {
    key,
    ready,
    close: () => {
      closed = true
      ready.then((w) => w.close()).catch(() => {})
    },
  }
  ready.catch(() => {
    if (!closed && pool.warm[slot] === warm) delete pool.warm[slot]
  })
  pool.warm[slot] = warm
}

/** Reads the login state in a process that never gets a prompt, so it costs nothing. */
async function readStatus(): Promise<ClaudeStatus> {
  let release = () => {}
  const held = new Promise<void>((r) => (release = r))
  // eslint-disable-next-line require-yield
  async function* noPrompt(): AsyncGenerator<SDKUserMessage> {
    await held
  }
  let q: Query | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  const proc = track("status", () => {
    release()
    q?.close()
  })
  try {
    const { query } = await sdk()
    q = query({ prompt: noPrompt(), options: options({ system: "-", model: claudeLive().model }) })
    const info = await Promise.race([
      q.accountInfo(),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("timeout")), 20_000))),
    ])
    return statusFrom(info)
  } catch {
    return { state: "error" }
  } finally {
    clearTimeout(timer)
    proc.close()
  }
}

export function statusFrom(info: {
  apiKeySource?: string
  tokenSource?: string
  subscriptionType?: string
  apiProvider?: string
}): ClaudeStatus {
  if (info.apiKeySource && info.apiKeySource !== "none") return { state: "api_key" }
  if (info.apiProvider && info.apiProvider !== "firstParty") return { state: "api_key" }
  if (!info.subscriptionType && (!info.tokenSource || info.tokenSource === "none")) return { state: "signed_out" }
  return { state: "signed_in", plan: info.subscriptionType ?? null }
}

export async function claudeStatus(): Promise<ClaudeStatus> {
  if (pool.status?.value.state === "signed_in" && Date.now() - pool.status.at < STATUS_TTL_MS) return pool.status.value
  pool.statusRun ??= readStatus().then((value) => {
    pool.status = { value, at: Date.now() }
    pool.statusRun = null
    return value
  })
  return pool.statusRun
}

/** Called when the dialer opens. */
export async function warmClaude(p: Setup, slot: Slot = "live"): Promise<ClaudeStatus> {
  touch()
  const status = await claudeStatus()
  if (status.state === "signed_in") startWarm(slot, p)
  return status
}

export function errorFor(code: string | undefined, text = ""): LlmError {
  if (code === "authentication_failed" || code === "oauth_org_not_allowed") return new LlmError("Claude is signed out", 401, "signed_out")
  if (code === "rate_limit" || code === "billing_error" || /usage limit|limit reached/i.test(text)) return new LlmError("Claude plan limit", 429, "claude_limit")
  if (code === "overloaded" || code === "server_error") return new LlmError("Claude overloaded", 503, "overloaded")
  if (code === "max_output_tokens") return new LlmError("Claude answer cut off", 502, "cut_off")
  return new LlmError("Claude request failed", 502, "failed")
}

export async function askClaude(p: ClaudeAsk): Promise<ClaudeAnswer> {
  const started = Date.now()
  touch()
  const status = await claudeStatus()
  if (status.state === "signed_out") throw new LlmError("Claude is signed out", 401, "signed_out")
  if (status.state === "api_key") throw new LlmError("API key login refused", 403, "api_key_refused")
  if (status.state === "error") throw new LlmError("Claude did not start", 502, "failed")

  // A newer live question makes the older answer useless.
  if (p.kind !== "task") for (const r of [...pool.running]) if (r.kind === p.kind) r.close()
  const slot = p.kind === "task" ? null : p.kind
  const waiting = slot && pool.warm[slot]
  const warm = waiting?.key === keyOf(p) ? waiting : null
  if (slot && warm) delete pool.warm[slot]
  else if (claudeProcessCount() >= MAX_PROCESSES) dropWarm()
  if (pool.running.size >= MAX_PROCESSES) throw new LlmError("Claude is busy", 503, "overloaded")

  let session: Query | WarmQuery | null = null
  let stopped = false
  let timedOut = false
  let stop = () => {}
  const ended = new Promise<never>((_, reject) => {
    stop = () => reject(new LlmError("Claude stopped", 504, timedOut ? "timeout" : "stopped"))
  })
  ended.catch(() => {})
  const proc = track(p.kind, () => {
    stopped = true
    session?.close()
    stop()
  })
  const timer = setTimeout(() => {
    timedOut = true
    proc.close()
  }, p.timeoutMs)

  const work = async (): Promise<ClaudeAnswer> => {
    const ready = warm?.ready ?? sdk().then(({ startup }) => startup({ options: options(p), initializeTimeoutMs: 20_000 }))
    const w = await ready
    session = w
    if (stopped) {
      w.close()
      throw new LlmError("Claude stopped", 504, "stopped")
    }
    const q = w.query(p.user)
    session = q
    let text = ""
    let firstTextMs: number | null = null
    for await (const m of q) {
      if (m.type === "system" && m.subtype === "init" && m.apiKeySource !== "none" && m.apiKeySource !== "oauth") {
        throw new LlmError("API key login refused", 403, "api_key_refused")
      }
      if (m.type === "stream_event" && m.event.type === "content_block_delta" && m.event.delta.type === "text_delta") {
        firstTextMs ??= Date.now() - started
        text += m.event.delta.text
        p.onText?.(text)
      }
      if (m.type === "assistant" && m.error) throw errorFor(m.error)
      if (m.type === "result") {
        if (m.is_error || m.subtype !== "success") throw errorFor(undefined, m.subtype === "success" ? m.result : "")
        const full = m.result.trim() || text.trim()
        if (!full) throw new LlmError("Empty Claude answer", 502, "empty")
        return { text: full, firstTextMs, totalMs: Date.now() - started }
      }
    }
    throw new LlmError("Empty Claude answer", 502, "empty")
  }

  // The next live question gets a process that is already started.
  if (slot) startWarm(slot, p)

  let outcome = "ok"
  let answered = false
  try {
    const answer = await Promise.race([work(), ended])
    answered = true
    return answer
  } catch (err) {
    const e = err instanceof LlmError ? err : errorFor(undefined, err instanceof Error ? err.message : "")
    outcome = e.reason
    if (e.reason === "signed_out") {
      pool.status = null
      dropWarm()
    }
    throw e
  } finally {
    clearTimeout(timer)
    proc.close()
    // On a practice call there was no room for it before: the other side's process was waiting too.
    if (slot && answered) startWarm(slot, p)
    touch()
    console.info(`[copilot] claude model=${p.model} kind=${p.kind} warm=${!!warm} outcome=${outcome} ms=${Date.now() - started}`)
  }
}

export function parseClaudeJson<T>(text: string): T {
  const start = text.indexOf("{")
  const end = text.lastIndexOf("}")
  try {
    return JSON.parse(text.slice(start, end + 1)) as T
  } catch {
    throw new LlmError("Claude did not return JSON", 502, "bad_answer")
  }
}

/** Claude first; if it can't answer or `check` refuses the answer, Gemini does, and `error` says why. */
export async function claudeJson<T>(
  p: Omit<ClaudeAsk, "onText">,
  check: (raw: unknown) => T,
  fallback: () => Promise<T>,
): Promise<{ value: T; provider: "claude" | "gemini"; error: LlmError | null }> {
  try {
    return { value: check(parseClaudeJson((await askClaude(p)).text)), provider: "claude", error: null }
  } catch (err) {
    const error = err instanceof LlmError ? err : errorFor(undefined)
    if (error.reason === "stopped") throw error // replaced by a newer question, or the call ended
    return { value: await fallback(), provider: "gemini", error }
  }
}
