// Practice calls: the made-up customer, whose turn it is, and the sound. No network.
//   npx tsx scripts/_practice-call-tests.ts
import { readFileSync } from "fs"
import { cleanTurns } from "../lib/copilot/server"
import { LlmError } from "../lib/copilot/llm"
import { pcmReader } from "../lib/copilot/pcm"
import { customerSystemPrompt, customerUserPrompt, greeting, parseCustomer } from "../lib/copilot/practice-customer"
import { isMood, MOODS, SITUATIONS } from "../lib/copilot/practice-moods"
import { callerWords, pauseFor, transcriptTurns } from "../lib/copilot/practice-turns"

let failed = 0
function check(name: string, ok: boolean, extra = "") {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? ` (${extra})` : ""}`)
  if (!ok) failed++
}
const reason = (fn: () => unknown) => {
  try {
    fn()
    return "no error"
  } catch (e) {
    return e instanceof LlmError ? e.reason : "not an LlmError"
  }
}

const lead = { companyName: "Demo Test Broker LLC", contactName: "Sam Demo", state: "TX", mcNumber: null, mcStatus: "active" }
const other = { name: "Example Propane", script: "## Opener\nHi [Name], we send you propane delivery jobs." }

// ── The customer ──
const prompt = customerSystemPrompt(lead, null, "friendly", 1)
check("customer: knows who they are", prompt.includes("You are Sam Demo, the owner of Demo Test Broker LLC in TX"))
check("customer: a LoadLinkers call has no script in the prompt", !prompt.includes("CALLER'S SCRIPT") && /freight brokerage/.test(prompt))
const propane = customerSystemPrompt(lead, other, "busy", 0)
check("customer: another campaign works out its business from the script, never freight", propane.includes("we send you propane delivery jobs") && !/freight|broker authority/i.test(propane.replace(lead.companyName, "")))
check("customer: every mood and situation makes a prompt", Object.keys(MOODS).every((m) => Array.from({ length: SITUATIONS }, (_, i) => [null, other].every((c) => !customerSystemPrompt(lead, c, m as keyof typeof MOODS, i).includes("undefined"))).every(Boolean)))
check("customer: moods from the browser are checked", isMood("busy") && !isMood("toString") && !isMood(3))
check("customer: picks up with a greeting, by name when there is one", greeting(1, "Sam Demo") === "Hello, this is Sam." && greeting(1, null) === "Hello?")
check("customer: the call is written from their side", /YOU: Hello\?\nCALLER: Hi Sam\./.test(customerUserPrompt([{ speaker: "broker", text: "Hello?" }, { speaker: "agent", text: "Hi Sam." }])))
check("customer: stage directions are not read out", parseCustomer({ say: "(sighs) Okay, *laughs* go on.", hang_up: false }).say === "Okay, go on.")
check("customer: hangs up only on a clear true", parseCustomer({ say: "Bye.", hang_up: true }).hangUp && !parseCustomer({ say: "Bye.", hang_up: "yes" }).hangUp)
check("customer: an empty line is an error, not silence", reason(() => parseCustomer({ say: " " })) === "bad_answer" && reason(() => parseCustomer(null)) === "bad_answer")

// ── Whose turn it is ──
const t = transcriptTurns("Broker: Hello?\nAgent: Hi Sam, this is\nAgent: Shahid with LoadLinkers. Is now (unclear)")
check("turns: read back from the live transcript, without the unclear mark", t.length === 3 && t[0].speaker === "broker" && t[2].text === "Shahid with LoadLinkers. Is now")
check("turns: only the caller's words count", callerWords(t).length === 9, String(callerWords(t).length))
check("turns: punctuation that comes later is not a new word", callerWords(transcriptTurns("Agent: hi sam")).join() === callerWords(transcriptTurns("Agent: Hi, Sam.")).join())
check("turns: a question is answered sooner than a pause between sentences", pauseFor(transcriptTurns("Agent: Which one helps you most?")) < pauseFor(transcriptTurns("Agent: We help new brokers.")))
check("turns: what the browser sends is checked", cleanTurns([{ speaker: "agent", text: " hi " }, { speaker: "boss", text: "x" }, null, { speaker: "broker", text: 4 }], 5).length === 1 && cleanTurns("x", 5).length === 0)
check("turns: only the last ones, and not too long", cleanTurns(Array.from({ length: 30 }, () => ({ speaker: "agent", text: "a".repeat(900) })), 12).every((x, _, all) => all.length === 12 && x.text.length === 600))

// ── The sound ──
const read = pcmReader()
const pieces = [read(new Uint8Array([0, 0x40, 0xff])), read(new Uint8Array([0x7f, 0, 0x80]))].map((p) => [...p])
check("sound: a sample cut in two by the download is put together", pieces[0].length === 1 && pieces[1].length === 2 && pieces[0][0] === 0.5 && Math.abs(pieces[1][0] - 1) < 0.001 && pieces[1][1] === -1, JSON.stringify(pieces))

// ── Who may use it ──
for (const p of ["app/api/copilot/practice/route.ts", "app/api/copilot/practice/audit/route.ts"]) {
  const src = readFileSync(p, "utf8")
  check(`${p}: admin only`, src.includes('if (!user?.isAdmin) return NextResponse.json({ error: "Not found" }, { status: 404 })'))
  check(`${p}: Claude only on the admin's computer`, /user\.local\s*\?\s*\(await claudeJson|useClaude: user\.local,/.test(src))
  check(`${p}: nothing is saved`, !/\.(insert|update|upsert)\(/.test(src))
}
check("agents still get their own practice page", readFileSync("app/(dashboard)/practice/page.tsx", "utf8").includes("<ScriptPractice"))

console.log(failed ? `\n${failed} FAILED` : "\nAll passed")
process.exit(failed ? 1 : 0)
