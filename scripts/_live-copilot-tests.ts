// Live copilot. No network: fetch is faked, and every transcript here is made up.
//   npx tsx scripts/_live-copilot-tests.ts
import { readFileSync } from "fs"
import { pickModels, readGeminiJson, thinkingConfig } from "../lib/copilot/gemini"
import { failureText, generateJson, LlmError } from "../lib/copilot/llm"
import { canUseClaudeLocal } from "../lib/copilot/claude-guard"
import { claudeEnv, errorFor, parseClaudeJson, statusFrom } from "../lib/copilot/claude-local"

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
    check(`${r}: new AI path and reason only for the admin in the database`, /isAdminInDb\(createAdminClient\(\), user\.id\)/.test(src) && /reliable: isAdmin/.test(src) && /isAdmin && \(await canUseClaudeLocal/.test(src) && /isAdmin \? failureText\(err\) : undefined/.test(src))
  }
  const button = read("components/leads/call-button.tsx")
  check("dialer: only the admin's call button turns the reason on", button.split("adminCopilot").length === 2 && button.indexOf("adminCopilot") < button.indexOf("function AgentCallButton"))
  check("dialer: reason is behind adminCopilot", /\{adminCopilot && wrapUpError &&/.test(read("components/leads/dialer-modal.tsx")))

  // ── Claude on this computer: who may use it ──
  const req = (host: string, extra: Record<string, string> = {}) => new Request("http://x/", { headers: { host, ...extra } })
  const admin = async () => true
  const agent = async () => false
  delete process.env.VERCEL
  delete process.env.COPILOT_CLAUDE_LOCAL
  check("guard: refused without the flag", !(await canUseClaudeLocal(req("localhost:3000"), "u", admin)))
  process.env.COPILOT_CLAUDE_LOCAL = "1"
  check("guard: admin on localhost or 127.0.0.1", (await canUseClaudeLocal(req("localhost:3000"), "u", admin)) && (await canUseClaudeLocal(req("127.0.0.1"), "u", admin)))
  check("guard: agent refused", !(await canUseClaudeLocal(req("localhost:3000"), "u", agent)))
  for (const h of ["sell.loadlinkers.co", "192.168.1.5:3000", "localhost.evil.com", "localhost:3000.evil.com"]) {
    check(`guard: host ${h} refused`, !(await canUseClaudeLocal(req(h), "u", admin)))
  }
  check("guard: tunnel in front of localhost refused", !(await canUseClaudeLocal(req("localhost:3000", { "x-forwarded-host": "abc.ngrok.app" }), "u", admin)))
  process.env.VERCEL = "1"
  check("guard: Vercel refused", !(await canUseClaudeLocal(req("localhost:3000"), "u", admin)))
  delete process.env.VERCEL
  for (const r of ["suggest", "summarize", "claude"]) {
    check(`guard: checked on the server in /api/copilot/${r}`, /canUseClaudeLocal\(request, user\.id\)/.test(read(`app/api/copilot/${r}/route.ts`)))
  }

  const env = claudeEnv({ Path: "p", USERPROFILE: "h", ANTHROPIC_API_KEY: "x", ANTHROPIC_AUTH_TOKEN: "x", ANTHROPIC_BASE_URL: "x", CLAUDECODE: "1", SUPABASE_SERVICE_ROLE_KEY: "x", SMTP_PASS: "x", CRON_SECRET: "x" })
  check("env: system variables stay, keys and secrets do not", Object.keys(env).join() === "Path,USERPROFILE")
  check("login: subscription accepted", statusFrom({ subscriptionType: "max", tokenSource: "claude.ai", apiProvider: "firstParty" }).state === "signed_in")
  check("login: signed out", statusFrom({ tokenSource: "none", apiProvider: "firstParty" }).state === "signed_out")
  check("login: API key and other providers refused", statusFrom({ apiKeySource: "/login managed key", subscriptionType: "max" }).state === "api_key" && statusFrom({ apiProvider: "bedrock" }).state === "api_key")
  check("claude errors: signed out and plan limit", errorFor("authentication_failed").reason === "signed_out" && errorFor("rate_limit").reason === "claude_limit")
  check("claude answer: JSON inside a code block", parseClaudeJson<{ a: number }>("```json\n{\"a\":1}\n```").a === 1)
  check("claude: the SDK is only loaded with a dynamic import", !/^import (?!type).*claude-agent-sdk/m.test(read("lib/copilot/claude-local.ts")))

  clearInterval(keepAlive)
  console.log(failed ? `\n${failed} FAILED` : "\nAll passed")
  process.exit(failed ? 1 : 0)
}
main()
