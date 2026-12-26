// Live copilot. No network: fetch is faked, and every transcript here is made up.
//   npx tsx scripts/_live-copilot-tests.ts
import { readFileSync } from "fs"
import { pickModels, readGeminiJson, thinkingConfig } from "../lib/copilot/gemini"
import { failureText, generateJson, LlmError } from "../lib/copilot/llm"
import { canUseClaudeLocal } from "../lib/copilot/claude-guard"
import { claudeEnv, errorFor, parseClaudeJson, statusFrom } from "../lib/copilot/claude-local"
import { instantLines, matchInstant, scriptLines } from "../lib/copilot/instant"
import { liveSystemPrompt, liveUserPrompt } from "../lib/copilot/live-answer"
import { parseLive } from "../lib/copilot/live-format"
import { beingRead, emptyLive, liveReducer, wasRead, type LiveLine } from "../lib/copilot/live-lines"
import { checkRateLimit } from "../lib/copilot/server"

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
  {
    const src = read("app/api/copilot/summarize/route.ts")
    check(`summarize: new AI path and reason only for the admin in the database`, /isAdminInDb\(createAdminClient\(\), user\.id\)/.test(src) && /reliable: isAdmin/.test(src) && /isAdmin && \(await canUseClaudeLocal/.test(src) && /isAdmin \? failureText\(err\) : undefined/.test(src))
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
  for (const r of ["live", "summarize", "claude"]) {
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

  // ── Agents keep their own panel and route ──
  const dialer = read("components/leads/dialer-modal.tsx")
  check("agents: old panel and old route, no Claude", /adminCopilot \? \(\s*<LivePanel/.test(dialer) && /\) : \(\s*<CopilotPanel/.test(dialer) && !/claude|live-/i.test(read("components/copilot/copilot-panel.tsx") + read("app/api/copilot/suggest/route.ts")))
  const agentButton = button.slice(button.indexOf("function AgentCallButton"))
  check("copilot: on by default for the admin, off for agents", /setCopilotOn\] = useState\(true\)/.test(button.slice(0, button.indexOf("function AgentCallButton"))) && /setCopilotOn\] = useState\(false\)/.test(agentButton))
  const liveRoute = read("app/api/copilot/live/route.ts")
  check("live route: refused for everyone but the admin, before reading anything", liveRoute.indexOf("isAdminInDb(createAdminClient(), user.id)") > 0 && liveRoute.indexOf("isAdminInDb(createAdminClient(), user.id)") < liveRoute.indexOf("request.json()"))
  check("rate limit: agents' limit is unchanged", checkRateLimit("t1") && !checkRateLimit("t1"))

  // ── Instant answers ──
  const said: Array<[string, string | null]> = [
    ["I think 69 might be too high for that", "expensive"],
    ["Is it free", "price"],
    ["I'm into a meeting, call me back", "busy"],
    ["please remove us from your call log", "remove"],
    ["you could get me loads?", "loads"],
    ["I couldn't understand what you just said", "unclear"],
    ["We're good, we have a system", "software"],
    ["I'm good, how are you?", null],
    // from the table
    ["Remove us.", "remove"], ["Stop calling.", "remove"], ["I can't understand you.", "unclear"], ["You\u2019re breaking up.", "unclear"],
    ["Too high.", "expensive"], ["Can you negotiate?", "expensive"], ["How much?", "price"], ["How much is it?", "price"], ["You can get me loads?", "loads"],
    ["Not interested.", "not-interested"], ["No, thanks.", "not-interested"], ["We use Ascend.", "software"], ["We have a system.", "software"],
    ["In a meeting.", "busy"], ["Call me back.", "busy"], ["Shoot me an email.", "email"], ["Who is this?", "who"], ["How did you get my number?", "who"],
    ["Still getting the insurance.", "not-started"], ["Tell me more.", "interested"], ["How does it work?", "interested"],
    // close, but something else
    ["Don't call me before nine.", null], ["No, it's not a bad time.", null], ["Are you free tomorrow?", null], ["We don't have a system.", null],
    ["What system do you have?", null], ["We already have loads from our shippers.", null], ["How much time does it take?", null], ["Yeah, go ahead.", null], ["Hello, this is Sam speaking.", null],
    ["I use a spreadsheet.", null], ["We're good.", "not-interested"], ["Please don't call me again.", "remove"], ["Sorry, I'm not interested, take me off your list.", "remove"],
  ]
  for (const [line, want] of said) check(`instant: "${line}" -> ${want ?? "no match"}`, matchInstant(line) === want, matchInstant(line) ?? "none")

  const vars = { contact: "Sam", me: "Alex", phone: null, authorityActive: true }
  const ready = [...instantLines(vars), ...scriptLines(vars)]
  check("ready lines: 12 answers and 5 steps, names filled", ready.length === 17 && !ready.some((l) => /\[me\]/.test(l.say)) && /^Hi Sam, this is Alex with LoadLinkers, on a recorded line\. You don't know me\. I saw your broker authority just went active\.$/.test(ready[12].say) && ready[12].ask === "Is now a bad time?")
  check("ready lines: right name, and invoices never promised", !ready.some((l) => /freightlink|invoice/i.test(l.say + l.ask)))
  check("ready lines: opener does not claim an active authority when it is not", !/went active/.test(scriptLines({ ...vars, authorityActive: false })[0].say))
  check("ready lines: missing names stay visible or are left out, never blank", /I'm \[your name\],/.test(instantLines({ ...vars, me: null })[1].say) && /^Hi, this is Alex/.test(scriptLines({ ...vars, contact: null })[0].say))

  // ── Half-finished streamed answers ──
  const whole = "SAY: It starts at $69 a month.\nASK: Can I show you?\nMEANS: They asked the price."
  check("stream: full answer", JSON.stringify(parseLive(whole)) === JSON.stringify({ say: "It starts at $69 a month.", ask: "Can I show you?", means: "They asked the price." }))
  check("stream: nothing shown before the first words", ["", "S", "SAY", "SAY:"].every((t) => parseLive(t).say === ""))
  check("stream: half a sentence", parseLive("SAY: It starts at $6").say === "It starts at $6")
  let clean = true
  for (let i = 0; i <= whole.length; i++) {
    const p = parseLive(whole.slice(0, i))
    if (!"It starts at $69 a month.".startsWith(p.say) || !"Can I show you?".startsWith(p.ask) || !"They asked the price.".startsWith(p.means)) clean = false
  }
  check("stream: cut at every character, a label never leaks into a line", clean)
  check("stream: '-' means no question; bold and quotes removed", parseLive('**SAY:** "Sorry to bother you."\nASK: -\nMEANS: x').ask === "" && parseLive('**SAY:** "Sorry to bother you."\nASK: -').say === "Sorry to bother you.")

  // ── What is on screen ──
  const L = (label: string, source: LiveLine["source"], shownAt: number, seconds: number | null = 1, say = `${label} words to read aloud on this call now`): LiveLine => ({ label, source, shownAt, seconds, say, ask: "", means: "" })
  let st = liveReducer(emptyLive, { type: "pick", line: L("Opener", "script", 0) })
  st = liveReducer(st, { type: "broker", now: 10_000, instant: L("Price", "instant", 10_000) })
  check("screen: instant answer goes up at once", st.main?.label === "Price" && st.previous?.label === "Opener")
  let next = liveReducer(st, { type: "answer", turn: 1, now: 60_000, line: L("Claude", "claude", 60_000, null), agentSaid: "" })
  check("screen: the AI answer waits under the instant one, however late", next.main?.label === "Price" && next.under?.label === "Claude")
  check("screen: click moves it up, and back again", liveReducer(next, { type: "bringUp", now: 61_000 }).main?.label === "Claude" && liveReducer(liveReducer(next, { type: "bringUp", now: 61_000 }), { type: "back", now: 62_000 }).main?.label === "Price")
  st = liveReducer(next, { type: "broker", now: 70_000, instant: null })
  check("screen: an answer to an older sentence is dropped", st.under === null && liveReducer(st, { type: "answer", turn: 1, now: 70_100, line: L("Old", "claude", 0), agentSaid: "" }) === st)
  next = liveReducer(st, { type: "answer", turn: 2, now: 71_000, line: L("Claude", "claude", 71_000, null), agentSaid: "" })
  check("screen: the next sentence's answer replaces a line that was already read", next.main?.label === "Claude")
  const cut = liveReducer(next, { type: "broker", now: 71_500, instant: null })
  check("screen: half an answer is removed when the broker speaks again", cut.main?.label === "Price")
  const full = liveReducer(next, { type: "answer", turn: 2, now: 72_000, line: L("Claude", "claude", 72_000), agentSaid: "" })
  const during = liveReducer(liveReducer(full, { type: "broker", now: 72_500, instant: null }), { type: "answer", turn: 3, now: 73_000, line: L("Newer", "claude", 73_000), agentSaid: "" })
  check("screen: a line being read is never replaced by the AI", during.main?.label === "Claude" && during.under?.label === "Newer")
  const heard = liveReducer(liveReducer(full, { type: "broker", now: 72_500, instant: null }), { type: "answer", turn: 3, now: 73_000, line: L("Newer", "claude", 73_000), agentSaid: "claude words to read aloud on this call now" })
  check("screen: once the transcript shows it was read, the next answer goes up", heard.main?.label === "Newer")
  check("reading: time and transcript", beingRead(L("a", "claude", 0), 2000, "") && !beingRead(L("a", "claude", 0), 60_000, "") && !wasRead(L("a", "claude", 0), "hello there"))

  // ── Prompt ──
  const lead = { companyName: "Example Freight LLC", contactName: null, state: "TX", mcNumber: null, mcStatus: null }
  const user = (urdu: boolean) => liveUserPrompt({ lead, agentName: "Alex" }, [{ speaker: "broker", text: "How much?" }], urdu)
  check("prompt: Urdu changes only MEANS", user(true).replace(/Write MEANS.*/, "") === user(false).replace(/Write MEANS.*/, "") && /MEANS in simple Roman Urdu/.test(user(true)))
  check("prompt: facts are in, and win over the knowledge base", /\$189/.test(liveSystemPrompt("kb", "lines")) && /the FACTS win/.test(liveSystemPrompt("kb", "lines")))

  clearInterval(keepAlive)
  console.log(failed ? `\n${failed} FAILED` : "\nAll passed")
  process.exit(failed ? 1 : 0)
}
main()
