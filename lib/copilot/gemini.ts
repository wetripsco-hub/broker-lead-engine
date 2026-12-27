// Gemini for the admin's copilot: bounded thinking, a time limit, fallback models
// and an exact reason when it fails. Agents still use geminiJson() in llm.ts.
//
// Why: Gemini counts its thinking tokens in maxOutputTokens, so a small limit cuts
// the JSON off (finishReason MAX_TOKENS). On the free tier the full Flash models also
// allow only 5 requests a minute and often hang, while Flash-Lite answers in 1-2 s.
import { LlmError, type LlmFailure, type LlmRequest } from "./llm"

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta"
const MAX_MODELS = 3
const DEFAULT_TIMEOUT_MS = 20_000

const version = (id: string) => parseFloat(id.match(/^gemini-(\d+(?:\.\d+)?)/)?.[1] ?? "0")

/** Models to try, in order: the two newest stable Flash-Lite, then the newest stable Flash. */
export function pickModels(ids: string[]): string[] {
  const newest = (re: RegExp) => ids.filter((id) => re.test(id)).sort((a, b) => version(b) - version(a))
  return [
    ...newest(/^gemini-[\d.]+-flash-lite$/).slice(0, 2),
    ...newest(/^gemini-[\d.]+-flash$/).slice(0, 1),
  ]
}

/** thinkingLevel exists from Gemini 3 on; older models reject it with a 400. */
export function thinkingConfig(model: string, more = false): { thinkingConfig?: { thinkingLevel: "LOW" | "HIGH" } } {
  return version(model) >= 3 ? { thinkingConfig: { thinkingLevel: more ? "HIGH" : "LOW" } } : {}
}

interface GeminiResponse {
  candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>
  promptFeedback?: { blockReason?: string }
  usageMetadata?: { promptTokenCount?: number; thoughtsTokenCount?: number; candidatesTokenCount?: number }
}

export function readGeminiJson<T>(data: GeminiResponse): T {
  const c = data.candidates?.[0]
  if (c?.finishReason === "MAX_TOKENS") throw new LlmError("Gemini answer cut off", 502, "cut_off")
  const text = (c?.content?.parts ?? []).filter((p) => !p.thought).map((p) => p.text ?? "").join("").trim()
  if (!text) {
    const blocked = data.promptFeedback?.blockReason || (c?.finishReason && c.finishReason !== "STOP")
    throw new LlmError("Empty Gemini response", 502, blocked ? "blocked" : "empty")
  }
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")) as T
  } catch {
    throw new LlmError("Gemini did not return JSON", 502, "bad_answer")
  }
}

export function reasonForStatus(status: number): LlmFailure {
  if (status === 429) return "quota"
  if (status === 401 || status === 403) return "bad_key"
  if (status >= 500) return "overloaded"
  return "failed"
}

let cachedModels: { ids: string[]; at: number } | null = null

async function models(key: string, signal: AbortSignal): Promise<string[]> {
  if (process.env.GEMINI_MODEL) return [process.env.GEMINI_MODEL]
  if (cachedModels && Date.now() - cachedModels.at < 6 * 3600_000) return cachedModels.ids
  const res = await fetch(`${GEMINI_BASE}/models?pageSize=200`, { headers: { "x-goog-api-key": key }, signal })
  if (!res.ok) throw new LlmError(`Gemini model list failed (${res.status})`, res.status, reasonForStatus(res.status))
  const { models: list } = (await res.json()) as {
    models?: Array<{ name: string; supportedGenerationMethods?: string[] }>
  }
  const ids = pickModels(
    (list ?? [])
      .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
      .map((m) => m.name.replace(/^models\//, "")),
  )
  if (ids.length === 0) throw new LlmError("No Gemini Flash model available", 503, "failed")
  cachedModels = { ids, at: Date.now() }
  return ids
}

/** Fetch errors (time limit, no network) as an LlmError with a reason. */
function asLlmError(err: unknown): LlmError {
  if (err instanceof LlmError) return err
  const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")
  return timedOut ? new LlmError("Gemini timed out", 504, "timeout") : new LlmError("Gemini request failed", 502, "network")
}

async function ask<T>(key: string, model: string, req: LlmRequest, signal: AbortSignal): Promise<T> {
  const started = Date.now()
  // Finish reason and token counts only. Never log the prompt, transcript or answer.
  const log = (outcome: string, d?: GeminiResponse) =>
    console.info(
      `[copilot] gemini model=${model} outcome=${outcome} finish=${d?.candidates?.[0]?.finishReason ?? "-"}` +
        ` in=${d?.usageMetadata?.promptTokenCount ?? 0} thinking=${d?.usageMetadata?.thoughtsTokenCount ?? 0}` +
        ` out=${d?.usageMetadata?.candidatesTokenCount ?? 0} ms=${Date.now() - started}`,
    )
  let data: GeminiResponse | undefined
  try {
    const res = await fetch(`${GEMINI_BASE}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: "user", parts: [{ text: req.user }] }],
        generationConfig: {
          responseMimeType: "application/json",
          maxOutputTokens: Math.max(req.maxTokens ?? 0, 2048),
          ...thinkingConfig(model, req.thinkMore),
        },
      }),
      signal,
    })
    if (!res.ok) throw new LlmError(`Gemini error (${res.status})`, res.status, reasonForStatus(res.status))
    data = (await res.json()) as GeminiResponse
    const out = readGeminiJson<T>(data)
    log("ok", data)
    return out
  } catch (err) {
    const e = asLlmError(err)
    log(e.reason, data)
    throw e
  }
}

export async function reliableGeminiJson<T>(req: LlmRequest): Promise<T> {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new LlmError("GEMINI_API_KEY not set", 500, "not_configured")

  const deadline = Date.now() + (req.timeoutMs ?? DEFAULT_TIMEOUT_MS)
  const left = () => Math.max(1, deadline - Date.now())
  let ids: string[]
  try {
    ids = (await models(key, AbortSignal.timeout(left()))).slice(0, MAX_MODELS)
  } catch (err) {
    throw asLlmError(err)
  }

  let first: LlmError | null = null
  for (const [i, model] of ids.entries()) {
    if (Date.now() >= deadline) break
    try {
      // Share the remaining time, so one hanging model can't use all of it.
      return await ask<T>(key, model, req, AbortSignal.timeout(Math.ceil(left() / (ids.length - i))))
    } catch (err) {
      const e = asLlmError(err)
      first ??= e
      if (e.reason === "bad_key") break // the same key fails on every model
    }
  }
  throw first ?? new LlmError("Gemini timed out", 504, "timeout")
}
