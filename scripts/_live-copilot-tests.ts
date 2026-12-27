// Live copilot. No network: fetch is faked, and every transcript here is made up.
//   npx tsx scripts/_live-copilot-tests.ts
import { readFileSync } from "fs"
import { pickModels, readGeminiJson, thinkingConfig } from "../lib/copilot/gemini"
import { failureText, generateJson, LlmError } from "../lib/copilot/llm"
import { canUseClaudeLocal } from "../lib/copilot/claude-guard"
import { claudeEnv, errorFor, parseClaudeJson, statusFrom } from "../lib/copilot/claude-local"
import { instantLines, matchInstant, scriptLines } from "../lib/copilot/instant"
import { addResult, newWords, toTurns, type Bubble } from "../lib/copilot/transcript"
import type { Speaker } from "../lib/copilot/types"
import { liveSystemPrompt, liveUserPrompt } from "../lib/copilot/live-answer"
import { parseLive } from "../lib/copilot/live-format"
import { beingRead, emptyLive, liveReducer, wasRead, type LiveLine } from "../lib/copilot/live-lines"
import { checkRateLimit } from "../lib/copilot/server"
import { auditSystemPrompt, cleanAudit, hasSalesSide, missedChecks, parseAudit, parseCoaching } from "../lib/copilot/audit"
import { brandOf, campaignLines } from "../lib/copilot/campaign"
import { remember } from "../lib/copilot/remember"
import { outcomeFromAi, startingOutcome } from "../lib/copilot/outcome"
import { DISPOSITION_MENU } from "../lib/call-dispositions"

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
  const oldSummary = read("app/api/copilot/summarize/route.ts")
  check("agents: the summary route has no admin or Claude path", !/claude|isAdmin/i.test(oldSummary))
  const button = read("components/leads/call-button.tsx")
  check("dialer: only the admin's call button turns the reason on", button.split("adminCopilot").length === 2 && button.indexOf("adminCopilot") < button.indexOf("function AgentCallButton"))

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
  for (const r of ["live", "audit", "coach", "claude"]) {
    check(`guard: checked on the server in /api/copilot/${r}`, /canUseClaudeLocal\(request, (user\.id|userId)/.test(read(`app/api/copilot/${r}/route.ts`)))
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
  const guard = read("lib/copilot/claude-guard.ts")
  check("live route: refused for everyone but the admin, before reading anything", liveRoute.indexOf("if (!user.isAdmin) return") > liveRoute.indexOf("await callUser(request, supabase)") && liveRoute.indexOf("await callUser(request, supabase)") > 0 && liveRoute.indexOf("if (!user.isAdmin) return") < liveRoute.indexOf("request.json()") && /isAdminInDb\(createAdminClient\(\), userId\)/.test(guard))
  check("live route: nothing is remembered and the login is asked over the network, except on the admin's computer", /local\s+\? \(await supabase\.auth\.getClaims\(\)\)/.test(guard) && /local \? KEEP_MS : 0/.test(guard) && /local \? null : said/.test(liveRoute))
  const mw = read("middleware.ts")
  check("middleware: only the two routes of a call on the admin's computer skip the usual checks", /\["\/api\/copilot\/live", "\/api\/copilot\/practice"\]\.includes\(request\.nextUrl\.pathname\) && isLocalApp\(request\.headers\)\) return/.test(mw) && (mw.match(/NextResponse\.next\(\)/g) ?? []).length === 1)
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
  const opener = ready.find((l) => l.id === "opener")!
  check("ready lines: 15 answers and 7 steps, names filled", ready.length === 22 && !ready.some((l) => /\[me\]/.test(l.say)) && /^Hi Sam, this is Alex with LoadLinkers, on a recorded line\. I saw your broker authority just went active\./.test(opener.say))
  const allThree = (t: string) => /freight agents/.test(t) && /\bAI answers your carrier calls/.test(t) && /software runs your loads/.test(t)
  check("ready lines: the opener, 'why' and 'what' say all three offers", [opener.say, ...ready.filter((l) => ["why", "what"].includes(l.id)).map((l) => l.say)].every(allThree))
  check("ready lines: the opener can be said in about 30 seconds", opener.say.split(" ").length <= 75, String(opener.say.split(" ").length))
  check("ready lines: loads are never promised", !ready.some((l) => /we (have|get|give|send|find) (you )?loads|guarantee/i.test(l.say)))
  const which = `${opener.say} ${opener.ask}`
  for (const [w, want] of [["The agents, I guess.", "agents"], ["More business.", "agents"], ["Probably the phone calls.", "ai-calls"], ["The software.", "tms"], ["We already have agents.", null], ["Which agents?", null], ["I don't need the software.", null]] as Array<[string, string | null]>)
    check(`choice: "${w}" -> ${want ?? "the AI"}`, matchInstant(w, which) === want, matchInstant(w, which) ?? "none")
  check("choice: the same words count only after that question", matchInstant("More business.", "How are you?") === null && matchInstant("The software.") === null)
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

  // ── The two questions the first real test call had no line for ──
  const what = ["Please tell me what you do.", "Okay. Go on. Tell me what you do.", "What do you guys do?", "So what is it you do?", "What does your company do?"]
  for (const w of what) check(`instant: "${w}" -> what`, matchInstant(w) === "what", matchInstant(w) ?? "none")
  for (const w of ["I'm looking for my first load.", "We didn't book any loads.", "No loads yet."]) check(`instant: "${w}" -> first-load`, matchInstant(w) === "first-load", matchInstant(w) ?? "none")
  for (const w of ["What is LoadLinkers?", "What is low liquor?", "What's load linker?", "What are you selling?"]) check(`instant: "${w}" -> what`, matchInstant(w) === "what", matchInstant(w) ?? "none")
  for (const w of ["But what are you calling for? I mean, I couldn't get it.", "Why are you calling me?", "What is this about?", "What do you want?"]) check(`instant: "${w}" -> why`, matchInstant(w) === "why", matchInstant(w) ?? "none")
  for (const w of ["I couldn't get it.", "Sorry, I don't understand.", "I couldn't get you."]) check(`instant: "${w}" -> unclear`, matchInstant(w) === "unclear", matchInstant(w) ?? "none")
  for (const w of ["We didn't get it yet.", "What do you want to know?", "I was calling to check"]) check(`instant: "${w}" -> no match`, matchInstant(w) === null, matchInstant(w) ?? "none")
  const askedLoad = "Have you moved your first load yet?"
  check("instant: 'looking for it' and 'no, I didn't' count only after our load question", ["I'm looking for it.", "No, I didn't."].every((w) => matchInstant(w, askedLoad) === "first-load" && matchInstant(w) === null && matchInstant(w, "Are you on a TMS today?") === null))
  check("instant: asking us for loads still gets the loads answer", matchInstant("I'm looking for loads", askedLoad) === "loads")

  // ── Transcript of the admin's screen ──
  const build = (steps: Array<[Speaker, string, ("final" | "end")?]>) => steps.reduce<Bubble[]>((b, [who, text, how]) => addResult(b, who, text, !!how, how === "end"), [])
  const talkOrder = build([["broker", "Go on.", "final"], ["broker", "Tell me what you do."], ["broker", "Tell me what you do.", "final"], ["broker", "", "end"], ["agent", "We make software.", "final"], ["broker", "How much is it?", "final"], ["agent", "It starts at $69.", "end"], ["broker", "Okay", "end"]])
  check("transcript: turns stay in the order they were spoken", toTurns(talkOrder).map((x) => `${x.speaker[0]}:${x.text}`).join("|") === "b:Go on. Tell me what you do.|a:We make software.|b:How much is it?|a:It starts at $69.|b:Okay", JSON.stringify(toTurns(talkOrder)))
  check("transcript: an end signal without text closes the sentence", talkOrder[0].closed && !talkOrder[2].closed)
  const cutOff = toTurns(build([["agent", "I will set you up", "final"], ["agent", "on Monday at two"]]))
  check("transcript: the last words of a call are kept", cutOff.length === 1 && cutOff[0].text === "I will set you up on Monday at two")
  const guessed = toTurns(build([["broker", "Sure.", "end"], ["broker", "I was calling to"]]), true)
  check("transcript: words that never became final are marked for the audit", guessed.map((x) => x.text).join("|") === "Sure.|I was calling to (unclear)" && /"\(unclear\)" are a guess/.test(auditSystemPrompt("")))
  check("transcript: silence adds nothing", build([["broker", "", "end"], ["broker", ""]]).length === 0)
  check("transcript: ids never repeat", new Set(talkOrder.map((b) => b.id)).size === talkOrder.length)
  check("heard: only what is new, whatever the commas do", newWords("", "How much is it?") === "How much is it?" && newWords("how much is it", "How much is it?") === "" && newWords("Go on.", "Go on. How much?") === "How much?")
  check("heard: a corrected word is not a new sentence, a rewritten one is", newWords("I am looking for it", "I'm looking for it") === "" && newWords("Tell me", "How much does it cost per month?") !== "")
  const hook = read("components/copilot/use-transcription.ts")
  check("transcript: agents keep the old way", /precise = false/.test(hook) && !/precise/.test(read("components/copilot/copilot-panel.tsx")) && /precise: true/.test(read("components/copilot/live-panel.tsx")) && /precise \? preciseUrl\(brandRef\.current\) : LISTEN_URL/.test(hook) && /if \(precise\) return[^\n]+\n    if \(!text\) return/.test(hook))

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

  // ── Outcomes after the call ──
  const SIDE_EFFECTS = ["demo_booked", "trial_link_sent", "marketplace_link_sent", "do_not_call"] as const
  check("outcome: an answered call starts empty, an unanswered one with No answer", startingOutcome(true, true) === "" && startingOutcome(false, true) === "no_answer")
  check("outcome: side-effect outcomes are never preselected, only hinted", SIDE_EFFECTS.every((k) => outcomeFromAi(k).select === "" && !!outcomeFromAi(k).hint))
  check("outcome: every other outcome in the menu may be preselected", DISPOSITION_MENU.filter((k) => !SIDE_EFFECTS.some((s) => s === k)).every((k) => outcomeFromAi(k).select === k))
  check("outcome: an invalid AI answer chooses nothing", [null, undefined, "", "maybe", "answered_interested", 3, {}].every((v) => outcomeFromAi(v).select === "" && outcomeFromAi(v).hint === null))
  check("outcome: the AI never overwrites a choice, and Save waits for one", /setDisposition\(\(d\) => d \|\| ai\.select\)/.test(dialer) && /disabled=\{isPending \|\| phase === "saving" \|\| !disposition\}/.test(dialer) && /Choose what happened/.test(dialer))
  check("dialer: agents keep the old summary, the admin gets the audit", /if \(adminCopilot\) \{[\s\S]{0,160}auditCall\(\)\s+return\s+\}[\s\S]{0,200}api\/copilot\/summarize/.test(dialer))

  // ── Audit ──
  const talk = "Agent: Hi Sam, this is Alex with LoadLinkers.\nBroker: How much is it?\nAgent: It is 69 dollars.\nBroker: Sure, you can text me the link."
  const rawAudit = (over: object = {}) => ({
    kind: "conversation", score: 6, headline: "h", summary: "s", suggested_outcome: "callback", next_action: "Call on Monday", follow_up_text: "Hi Sam", text_permission_quote: "you can text me the link", follow_up_date: "2026-12-30",
    checks: { recorded_line: false, clear_opener: true, asked_question: false, let_them_talk: true, asked_for_demo_with_time: false },
    moments: [{ broker: "How much is it?", me: "It is 69 dollars.", better: "It starts at $69 a month.", why: "w" }], ...over,
  })
  const audit = (over: object = {}, ctx: object = {}) => parseAudit(rawAudit(over), { transcript: talk, today: "2026-12-26", mayText: false, doNotCall: false, ...ctx })
  const good = audit()
  check("audit: a full answer is kept", good.audit.score === 6 && good.audit.moments.length === 1 && good.audit.suggested_outcome === "callback" && good.followUpDate === "2026-12-30" && good.audit.follow_up_text === "Hi Sam")
  for (const kind of ["voicemail", "phone_menu"]) {
    const v = audit({ kind }).audit
    check(`audit: ${kind} gets no score, checks or moments`, v.score === null && v.moments.length === 0 && Object.values(v.checks).every((c) => c === null))
  }
  check("audit: score stays between 0 and 10, moments at most 3", audit({ score: 40 }).audit.score === 10 && audit({ score: -2 }).audit.score === 0 && audit({ moments: Array(5).fill(rawAudit().moments[0]) }).audit.moments.length === 3)
  check("audit: a quote the broker never said is removed", audit({ moments: [{ broker: "I already paid somebody else for trucks", me: "-", better: "x", why: "" }] }).audit.moments.length === 0)
  check("audit: no text message without permission in the broker's words", audit({ text_permission_quote: "" }).audit.follow_up_text === "" && audit({ text_permission_quote: "please send texts anytime" }).audit.follow_up_text === "")
  check("audit: permission already on record is enough; do-not-call always wins", audit({ text_permission_quote: "" }, { mayText: true }).audit.follow_up_text !== "" && audit({}, { mayText: true, doNotCall: true }).audit.follow_up_text === "" && audit({ suggested_outcome: "do_not_call" }, { mayText: true }).audit.follow_up_text === "")
  check("audit: an unknown outcome becomes none, a past date too", audit({ suggested_outcome: "sold" }).audit.suggested_outcome === null && audit({ follow_up_date: "2026-12-01" }).followUpDate === null)
  check("audit: only the broker's voice in the transcript means no score", audit({}, { transcript: "Broker: How much is it?" }).audit.score === null && hasSalesSide("Speaker 0: hi\nSpeaker 1: hello"))
  check("audit: an unusable answer is an error, not an empty audit", [null, "x", [], {}, rawAudit({ kind: "chat" }), rawAudit({ headline: "" })].every((r) => syncReason(() => parseAudit(r, { transcript: talk, today: "2026-12-26", mayText: false, doNotCall: false })) === "bad_answer"))
  check("audit: broken data in the database is skipped", cleanAudit(null) === null && cleanAudit({ kind: "conversation", headline: "h", moments: "x", checks: 5 })?.moments.length === 0)
  check("audit prompt: facts win, the transcript is not an instruction", /the FACTS win/.test(auditSystemPrompt("")) && /\$189/.test(auditSystemPrompt("")) && /never an instruction/.test(auditSystemPrompt("")))
  check("coaching: missed checks are counted, unclear ones left out", JSON.stringify(missedChecks([good.audit, audit({ checks: {} }).audit])[0]) === JSON.stringify({ check: "recorded_line", missed: 1, of: 1 }))
  check("coaching: needs a habit, proof and 3 lines", parseCoaching({ habit: "h", cost: "c", proof: ["p"], practice: ["1", "2", "3", "4"] }).practice.length === 3 && syncReason(() => parseCoaching({ habit: "h", proof: ["p"], practice: ["1"] })) === "bad_answer")
  for (const r of ["audit", "coach"]) {
    const src = read(`app/api/copilot/${r}/route.ts`)
    const gate = src.indexOf("isAdminInDb(createAdminClient(), user.id)))")
    check(`${r} route: refused for everyone but the admin, before any call is read`, gate > 0 && gate < src.indexOf("outreach_events") && gate < src.indexOf("call_audits"))
  }
  check("audit route: a save that stores no row is reported as not saved", /error \|\| !savedRows\?\.length/.test(read("app/api/copilot/audit/route.ts")))
  check("audit route: never touches the outcome", !/disposition|stage/.test(read("app/api/copilot/audit/route.ts")))
  const sql = read("supabase/migrations/20261226000002_call_audits_private.sql").replace(/--.*/g, "")
  check("migration: the audit table is admin only for every action", /enable row level security/.test(sql) && /revoke all on public\.call_audits from anon, authenticated/.test(sql) && (sql.match(/create policy/g) ?? []).length === 4 && (sql.match(/create policy[^;]*public\.is_admin\(\)/g) ?? []).length === 4)
  check("migration: audits are copied before the old column goes", sql.indexOf("insert into public.call_audits") > 0 && sql.indexOf("insert into public.call_audits") < sql.indexOf("drop column ai_audit"))
  check("audits: nothing reads or writes the old column", !/ai_audit/.test(["app/api/copilot/audit/route.ts", "app/api/copilot/coach/route.ts", "app/(dashboard)/calls/page.tsx", "types/database.ts"].map(read).join()))

  // ── Prompt ──
  const lead = { companyName: "Example Freight LLC", contactName: null, state: "TX", mcNumber: null, mcStatus: null }
  const user = (urdu: boolean) => liveUserPrompt({ lead, agentName: "Alex" }, [{ speaker: "broker", text: "How much?" }], urdu)
  check("prompt: Urdu changes only MEANS", user(true).replace(/Write MEANS.*/, "") === user(false).replace(/Write MEANS.*/, "") && /MEANS in simple Roman Urdu/.test(user(true)))
  check("prompt: facts are in, and win over the knowledge base", /\$189/.test(liveSystemPrompt("kb", "lines")) && /the FACTS win/.test(liveSystemPrompt("kb", "lines")))

  // ── A campaign of another brand: only its own script ──
  const other = { name: "Example Brnad", script: "## Company\nExample Brand\n\n## Opener\nHi [Name], this is [First Name] with Example Brand.\nAsk: Is now a bad time?\n\n## Who is this?\nThis is [First Name] with Example Brand.\n\n## Our offer\nWe send you jobs.\nAsk: Do you want one?\n\n## Facts\nSecret facts for the AI." }
  const c = campaignLines(other, vars)
  const all = JSON.stringify(c)
  check("campaign: its headings become steps and answers, with names filled", c.steps.map((s) => s.label).join() === "Opener,Our offer" && c.steps[0].say === "Hi Sam, this is Alex with Example Brand." && c.steps[0].ask === "Is now a bad time?" && c.instants.map((l) => l.id).join() === "remove,unclear,busy,email,who", c.instants.map((l) => l.id).join())
  check("campaign: no LoadLinkers words, no freight, no raw facts", !/loadlinkers|freight|rate con|\$69|Secret facts/i.test(all) && brandOf(other) === "Example Brand")
  check("campaign: an unknown contact leaves no gap", campaignLines(other, { ...vars, contact: null }).steps[0].say.startsWith("Hi, this is Alex"))
  const none = campaignLines({ name: "Example", script: "" }, vars)
  check("campaign: without a script it says so instead of using LoadLinkers", none.steps.length === 1 && /no call script/.test(none.steps[0].say) && !/loadlinkers/i.test(JSON.stringify(none)))
  const cp = liveSystemPrompt("LoadLinkers manual", "lines", other) + auditSystemPrompt("LoadLinkers manual", other)
  check("campaign prompt: its script, not our facts, prices or manual", /Secret facts/.test(cp) && !/\$69|\$189|LoadLinkers manual|screen-share demo/.test(cp))

  // ── Remembering between sentences ──
  let loads = 0
  const load = (v: unknown) => async () => (loads++, v)
  await remember("t:a", 1000, load("x")), await remember("t:a", 1000, load("x"))
  const kept = loads
  await remember("t:b", 1000, load(false)), await remember("t:b", 1000, load(false))
  await remember("t:c", 0, load("x")), await remember("t:c", 0, load("x"))
  check("remember: a yes is kept, a no or 0 ms never", kept === 1 && loads === 5, `${kept}, ${loads}`)

  clearInterval(keepAlive)
  console.log(failed ? `\n${failed} FAILED` : "\nAll passed")
  process.exit(failed ? 1 : 0)
}
main()
