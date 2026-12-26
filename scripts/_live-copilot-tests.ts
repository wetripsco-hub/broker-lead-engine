// Live copilot. No network: fetch is faked, and every transcript here is made up.
//   npx tsx scripts/_live-copilot-tests.ts
import { readFileSync } from "fs"
import { pickModels, readGeminiJson, thinkingConfig } from "../lib/copilot/gemini"
import { failureText, generateJson, LlmError } from "../lib/copilot/llm"

export {}
let failed = 0
function check(name: string, ok: boolean, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`)
  if (!ok) failed++
}
const read = (p: string) => readFileSync(p, "utf8")
const reasonOf = async (p: Promise<unknown>) => {
  try {
    await p
    return "no error"
  } catch (e) {
    return e instanceof LlmError ? e.reason : "not an LlmError"
  }
}
const syncReason = (fn: () => unknown) => {
  try {
    fn()
    return "no error"
  } catch (e) {
    return e instanceof LlmError ? e.reason : "not an LlmError"
  }
}

const NAMES = ["gemini-3.8-flash", "gemini-3.6-flash", "gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-3.1-flash-lite-preview", "gemini-3.8-flash-tts", "gemini-omni-1.2-flash"]
const answer = (text: string, finishReason = "STOP") => ({ status: 200, body: { candidates: [{ finishReason, content: { parts: [{ text }] } }] } })
const SECRET = "made-up words from a call"

async function main() {
  // AbortSignal.timeout() does not keep Node running, so a faked hanging request would end the script early.
  const keepAlive = setInterval(() => {}, 1000)
  process.env.LLM_PROVIDER = "gemini"
  process.env.GEMINI_API_KEY = "test-key"
  delete process.env.GEMINI_MODEL

  check("models: fast Lite models first, then full Flash; no preview, TTS or omni", pickModels(NAMES).join() === "gemini-3.5-flash-lite,gemini-3.1-flash-lite,gemini-3.8-flash")
  check("thinking: low on Gemini 3+, not sent to older models", thinkingConfig("gemini-3.5-flash-lite").thinkingConfig?.thinkingLevel === "LOW" && !thinkingConfig("gemini-2.5-flash").thinkingConfig)
  check("answer: cut off is reported even when some text arrived", syncReason(() => readGeminiJson({ candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: '{"summary": "The bro' }] } }] })) === "cut_off")
  check("answer: empty", syncReason(() => readGeminiJson({ candidates: [{ finishReason: "STOP" }] })) === "empty")
  check("answer: blocked", syncReason(() => readGeminiJson({ promptFeedback: { blockReason: "SAFETY" } })) === "blocked")
  check("answer: not JSON", syncReason(() => readGeminiJson({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "Sure!" }] } }] })) === "bad_answer")

  // ── Fake Gemini ──
  const realFetch = globalThis.fetch
  const realInfo = console.info
  const logs: string[] = []
  let calls: Array<{ model: string; config: Record<string, unknown> }> = []
  let reply: (model: string) => { status: number; body: unknown } | "hang" = () => answer("{}")
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    if (String(url).includes("/models?")) {
      return Response.json({ models: NAMES.map((n) => ({ name: `models/${n}`, supportedGenerationMethods: ["generateContent"] })) })
    }
    const model = String(url).match(/models\/([^:]+):/)![1]
    calls.push({ model, config: JSON.parse(String(init?.body)).generationConfig })
    const r = reply(model)
    if (r === "hang") {
      return new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)))
    }
    return Response.json(r.body, { status: r.status })
  }) as typeof fetch
  console.info = (...a: unknown[]) => void logs.push(a.join(" "))
  const run = (over: object = {}) => {
    calls = []
    return generateJson<{ summary: string }>({ system: "s", user: SECRET, maxTokens: 500, reliable: true, timeoutMs: 600, ...over })
  }

  reply = (m) => (m === "gemini-3.5-flash-lite" ? answer('{"summary": "cut', "MAX_TOKENS") : answer('{"summary":"ok"}'))
  const out = await run()
  check("fallback: a cut-off answer moves to the next model", out.summary === "ok" && calls.map((c) => c.model).join() === "gemini-3.5-flash-lite,gemini-3.1-flash-lite")
  check("request: enough room for the answer even when the caller asks for 500", calls[0].config.maxOutputTokens === 2048)

  reply = (m) => (m === "gemini-3.5-flash-lite" ? "hang" : answer('{"summary":"ok"}'))
  check("fallback: a hanging model does not use up all the time", (await run()).summary === "ok")

  reply = () => ({ status: 429, body: {} })
  check("failure: request limit", (await reasonOf(run())) === "quota" && calls.length === 3)
  reply = () => ({ status: 503, body: {} })
  check("failure: overloaded", (await reasonOf(run())) === "overloaded")
  reply = () => "hang"
  const t = Date.now()
  check("failure: stops at the time limit", (await reasonOf(run())) === "timeout" && Date.now() - t < 2000)
  reply = () => ({ status: 403, body: {} })
  check("failure: a rejected key is not retried", (await reasonOf(run())) === "bad_key" && calls.length === 1)

  check("log: finish reason and tokens, never the transcript", logs.some((l) => /finish=MAX_TOKENS/.test(l)) && !logs.join().includes(SECRET) && !logs.join().includes("test-key"))

  // ── Agents keep the old request ──
  reply = () => answer('{"summary":"ok"}')
  await run({ reliable: false })
  check("agents: request is unchanged", calls.length === 1 && calls[0].model === "gemini-3.8-flash" && calls[0].config.maxOutputTokens === 500 && !("thinkingConfig" in calls[0].config))

  globalThis.fetch = realFetch
  console.info = realInfo

  check("reason text: never the raw error", failureText(new Error("secret detail")) === "the AI request failed.")
  for (const r of ["suggest", "summarize"]) {
    const src = read(`app/api/copilot/${r}/route.ts`)
    check(`${r}: new AI path and reason only for the admin in the database`, /isAdminInDb\(createAdminClient\(\), user\.id\)/.test(src) && /reliable: isAdmin/.test(src) && /isAdmin \? failureText\(err\) : undefined/.test(src))
  }
  const button = read("components/leads/call-button.tsx")
  check("dialer: only the admin's call button turns the reason on", button.split("adminCopilot").length === 2 && button.indexOf("adminCopilot") < button.indexOf("function AgentCallButton"))
  check("dialer: reason is behind adminCopilot", /\{adminCopilot && wrapUpError &&/.test(read("components/leads/dialer-modal.tsx")))

  clearInterval(keepAlive)
  console.log(failed ? `\n${failed} FAILED` : "\nAll passed")
  process.exit(failed ? 1 : 0)
}
main()
