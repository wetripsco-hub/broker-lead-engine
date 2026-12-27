// Provider-agnostic JSON generation. LLM_PROVIDER = gemini (default) | anthropic.
import { reliableGeminiJson } from "./gemini"

export type LlmFailure =
  | "quota"
  | "timeout"
  | "overloaded"
  | "cut_off"
  | "empty"
  | "blocked"
  | "bad_answer"
  | "bad_key"
  | "not_configured"
  | "network"
  | "signed_out"
  | "api_key_refused"
  | "claude_limit"
  | "stopped"
  | "failed"

const FAILURE_TEXT: Record<LlmFailure, string> = {
  quota: "the AI's request limit is used up. Try again in a minute; if it keeps failing, the daily limit is reached.",
  timeout: "the AI took too long to answer.",
  overloaded: "the AI service is overloaded right now.",
  cut_off: "the AI's answer was cut off.",
  empty: "the AI sent an empty answer.",
  blocked: "the AI service refused this text.",
  bad_answer: "the AI's answer could not be read.",
  bad_key: "the AI key was rejected. Check it in the settings.",
  not_configured: "the AI key is not set up.",
  network: "the AI service could not be reached.",
  signed_out: "Claude is not signed in. Open a terminal, run `claude`, sign in, then try again.",
  api_key_refused: "Claude is signed in with an API key, not your subscription, so it was not used.",
  claude_limit: "your Claude plan's usage limit is reached.",
  stopped: "a newer question replaced this one.",
  failed: "the AI request failed.",
}

/** Short reason that is safe to show on screen (no provider message, no transcript). */
export function failureText(err: unknown): string {
  return FAILURE_TEXT[err instanceof LlmError ? err.reason : "failed"]
}

export class LlmError extends Error {
  constructor(message: string, public status: number, public reason: LlmFailure = "failed") {
    super(message)
  }
  get rateLimited() {
    return this.status === 429
  }
}

export function llmProvider(): "gemini" | "anthropic" {
  return process.env.LLM_PROVIDER === "anthropic" ? "anthropic" : "gemini"
}

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
const ANTHROPIC_MODEL = "claude-haiku-4-5-20251001"

// The Gemini model id is not hardcoded: GEMINI_MODEL overrides, otherwise the
// newest stable (non-lite, non-preview) "flash" model is looked up from the
// official ListModels endpoint and cached for a few hours per instance.
let cachedGeminiModel: { id: string; at: number } | null = null

async function geminiModel(key: string): Promise<string> {
  if (process.env.GEMINI_MODEL) return process.env.GEMINI_MODEL
  if (cachedGeminiModel && Date.now() - cachedGeminiModel.at < 6 * 3600_000) return cachedGeminiModel.id

  const res = await fetch(`${GEMINI_BASE}/models?pageSize=200`, { headers: { "x-goog-api-key": key } })
  if (!res.ok) throw new LlmError(`Gemini model list failed (${res.status})`, res.status)
  const { models } = (await res.json()) as {
    models?: Array<{ name: string; supportedGenerationMethods?: string[] }>
  }
  const version = (id: string) => parseFloat(id.match(/(\d+(?:\.\d+)?)/)?.[1] ?? "0")
  const candidates = (models ?? [])
    .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((id) => /^gemini-[\d.]+-flash$/.test(id))
    .sort((a, b) => version(b) - version(a))
  if (candidates.length === 0) throw new LlmError("No Gemini Flash model available", 503)
  cachedGeminiModel = { id: candidates[0], at: Date.now() }
  return candidates[0]
}

function parseJson<T>(raw: string): T {
  const cleaned = raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")
  return JSON.parse(cleaned) as T
}

export interface LlmRequest {
  /** Stable part of the prompt (rules + knowledge base). Cached where supported. */
  system: string
  /** Per-request part (lead context + conversation). */
  user: string
  maxTokens?: number
  /** Admin copilot: time limit, fallback models and a reason on failure (see gemini.ts). */
  reliable?: boolean
  /** Total time for all attempts. Only used with `reliable`. */
  timeoutMs?: number
  /** Nobody is waiting on the phone: let the model think longer. Only used with `reliable`. */
  thinkMore?: boolean
}

export async function generateJson<T>(req: LlmRequest): Promise<T> {
  if (llmProvider() === "anthropic") return anthropicJson<T>(req)
  return req.reliable ? reliableGeminiJson<T>(req) : geminiJson<T>(req)
}

async function geminiJson<T>(req: LlmRequest): Promise<T> {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new LlmError("GEMINI_API_KEY not set", 500)
  const model = await geminiModel(key)
  const res = await fetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: req.system }] },
      contents: [{ role: "user", parts: [{ text: req.user }] }],
      generationConfig: {
        responseMimeType: "application/json",
        temperature: 0.4,
        maxOutputTokens: req.maxTokens ?? 1024,
      },
    }),
  })
  if (!res.ok) throw new LlmError(`Gemini error (${res.status})`, res.status)
  const data = await res.json()
  const text: string | undefined = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("")
  if (!text) throw new LlmError("Empty Gemini response", 502)
  return parseJson<T>(text)
}

async function anthropicJson<T>(req: LlmRequest): Promise<T> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) throw new LlmError("ANTHROPIC_API_KEY not set", 500)
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": key,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: ANTHROPIC_MODEL,
      max_tokens: req.maxTokens ?? 1024,
      temperature: 0.4,
      // The system block (rules + KB) is identical across a call's requests,
      // so mark it cacheable.
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: [
        { role: "user", content: req.user },
        { role: "assistant", content: "{" },
      ],
    }),
  })
  if (!res.ok) throw new LlmError(`Anthropic error (${res.status})`, res.status)
  const data = await res.json()
  const text: string | undefined = data?.content?.[0]?.text
  if (!text) throw new LlmError("Empty Anthropic response", 502)
  return parseJson<T>("{" + text)
}
