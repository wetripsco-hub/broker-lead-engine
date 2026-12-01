// Agent notices (ticker/popup/call stop), script practice matching, mic rating.
// Run: npx tsx scripts/_notices-practice-tests.ts
import { readFileSync } from "node:fs"
import {
  buildAgentBanner,
  firstBlock,
  noticeBlock,
  noticeState,
  trainingRemaining,
  validateNotice,
  type BlockContext,
  type NoticeRow,
} from "@/lib/notices"
import {
  advance,
  flatten,
  paceStats,
  paceVerdict,
  passed,
  plausibleReading,
  scoreTranscript,
  splitSpoken,
  startState,
  summarize,
  tokenizeLine,
  tokenizeScript,
} from "@/lib/practice/match"
import { practiceSections, sectionItemIds } from "@/lib/practice/units"
import { dbToMeter, liveMicHint, rateMic } from "@/lib/mic/check"

let failures = 0
function check(name: string, ok: boolean, detail?: unknown) {
  if (!ok) failures++
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || detail === undefined ? "" : `\n        got ${JSON.stringify(detail)}`}`)
}

const NOW = new Date("2026-12-01T10:00:00Z")
const hoursFromNow = (h: number) => new Date(NOW.getTime() + h * 3_600_000).toISOString()
const SECTIONS = Object.keys(sectionItemIds())
const ITEMS = sectionItemIds()

function notice(over: Partial<NoticeRow> = {}): NoticeRow {
  return {
    id: "n1",
    agent_id: "a1",
    title: "Mic",
    message: "Change your mic",
    display: "ticker",
    block_calls: false,
    block_until: null,
    block_until_training: false,
    required_sections: [],
    require_mic: false,
    created_at: hoursFromNow(-1),
    acknowledged_at: null,
    ended_at: null,
    block_lifted_at: null,
    ...over,
  }
}
const ctx = (over: Partial<BlockContext> = {}): BlockContext => ({ now: NOW, passedAttempts: [], sectionItems: ITEMS, micCheckedAt: null, ...over })

// ── Validation ───────────────────────────────────────────────────────────────
const base = { title: "Mic", message: "Change your mic", display: "ticker", block: "none", sections: [] as string[], requireMic: false }
check("validate: needs a message", !validateNotice({ ...base, message: "  " }, SECTIONS, NOW).ok)
check("validate: bad display rejected", !validateNotice({ ...base, display: "banner" }, SECTIONS, NOW).ok)
check("validate: bad block choice rejected", !validateNotice({ ...base, block: "forever" }, SECTIONS, NOW).ok)
{
  const r = validateNotice({ ...base, block: "2d" }, SECTIONS, NOW)
  check("validate: 2 days = block until now+48h", r.ok && r.row.block_calls && r.row.block_until === hoursFromNow(48), r)
  const none = validateNotice({ ...base, title: "  " }, SECTIONS, NOW)
  check("validate: no stop = no block fields", none.ok && !none.row.block_calls && none.row.block_until === null)
  check("validate: empty title gets a default", none.ok && none.row.title === "Notice from admin")
  const t0 = validateNotice({ ...base, block: "training" }, SECTIONS, NOW)
  check("validate: training stop needs a section or the mic check", !t0.ok)
  const t1 = validateNotice({ ...base, block: "training", sections: ["opener", "nonsense"], requireMic: true }, SECTIONS, NOW)
  check("validate: training keeps real sections only", t1.ok && t1.row.required_sections.join() === "opener" && t1.row.require_mic && t1.row.block_until_training, t1)
  check("validate: long message rejected", !validateNotice({ ...base, message: "x".repeat(1001) }, SECTIONS, NOW).ok)
}

// ── Timed call stop ──────────────────────────────────────────────────────────
{
  const n = notice({ block_calls: true, block_until: hoursFromNow(48) })
  const b = noticeBlock(n, ctx(), (iso) => `T(${iso})`)
  check("timed stop: blocked, message has the end time", b.blocked && b.until === n.block_until && /until T\(/.test(b.message ?? ""), b)
  check("timed stop: over after the time", !noticeBlock(n, ctx({ now: new Date(hoursFromNow(48)) })).blocked)
  check("timed stop: admin ended it", !noticeBlock({ ...n, ended_at: hoursFromNow(-0.5) }, ctx()).blocked)
  check("timed stop: admin lifted it", !noticeBlock({ ...n, block_lifted_at: hoursFromNow(-0.5) }, ctx()).blocked)
  check("no stop on a plain notice", !noticeBlock(notice(), ctx()).blocked)
}

// ── Training call stop ───────────────────────────────────────────────────────
{
  const opener = ITEMS["opener"]
  const n = notice({ block_calls: true, block_until_training: true, required_sections: ["opener", "short"], require_mic: true })
  const need = opener.length + ITEMS["short"].length
  const r0 = trainingRemaining(n, ctx())
  check("training: nothing done = everything missing", r0.items === need && r0.mic, r0)
  const b0 = noticeBlock(n, ctx())
  check("training: message says what is left", b0.blocked && /pass \d+ more script parts?/.test(b0.message ?? "") && /Mic check/.test(b0.message ?? ""), b0.message)

  const allItems = [...opener, ...ITEMS["short"]]
  const done = allItems.map((id) => ({ item_id: id, created_at: hoursFromNow(-0.5) }))
  check("training: parts passed but no mic check = still blocked", noticeBlock(n, ctx({ passedAttempts: done })).blocked)
  check("training: all parts + fresh mic check = calls back on", !noticeBlock(n, ctx({ passedAttempts: done, micCheckedAt: hoursFromNow(-0.2) })).blocked)
  check("training: a mic pass from BEFORE the notice doesn't count", noticeBlock(n, ctx({ passedAttempts: done, micCheckedAt: hoursFromNow(-5) })).blocked)
  const old = allItems.map((id) => ({ item_id: id, created_at: hoursFromNow(-10) }))
  check("training: parts passed BEFORE the notice don't count", trainingRemaining(n, ctx({ passedAttempts: old, micCheckedAt: hoursFromNow(-0.2) })).items === need)
  const partial = done.slice(0, 1)
  check("training: partial progress counts down", trainingRemaining(n, ctx({ passedAttempts: partial })).items === need - 1)

  const micOnly = notice({ block_calls: true, block_until_training: true, require_mic: true })
  check("training: mic-only stop lifts on a fresh mic pass", !noticeBlock(micOnly, ctx({ micCheckedAt: hoursFromNow(-0.1) })).blocked && noticeBlock(micOnly, ctx()).blocked)
  const empty = notice({ block_calls: true, block_until_training: true })
  check("training: no requirement set = only the admin can lift", noticeBlock(empty, ctx()).blocked && !noticeBlock({ ...empty, block_lifted_at: hoursFromNow(-1) }, ctx()).blocked)
}

// ── What the agent sees ──────────────────────────────────────────────────────
{
  const ticker = notice({ id: "t1", display: "ticker", created_at: hoursFromNow(-3) })
  const popup = notice({ id: "p1", display: "popup", created_at: hoursFromNow(-2), block_calls: true, block_until: hoursFromNow(24) })
  const b = buildAgentBanner([ticker, popup], ctx())
  check("banner: unread popup is shown as a popup, with the stop line", b.popups.length === 1 && b.popups[0].id === "p1" && !!b.popups[0].blockLine, b)
  check("banner: ticker notice runs in the ticker", b.ticker.some((t) => t.id === "t1" && t.tone === "info"))
  const b2 = buildAgentBanner([ticker, { ...popup, acknowledged_at: hoursFromNow(-1) }], ctx())
  check("banner: after reading, the popup's call stop stays in the ticker (red)", b2.popups.length === 0 && b2.ticker.some((t) => t.id === "p1" && t.tone === "block"), b2)
  const both = notice({ id: "b1", display: "both", created_at: hoursFromNow(-2) })
  const bb = buildAgentBanner([both], ctx())
  check("banner: 'both' shows the popup AND the ticker at the same time", bb.popups.length === 1 && bb.ticker.some((t) => t.id === "b1"), bb)
  const bb2 = buildAgentBanner([{ ...both, acknowledged_at: hoursFromNow(-1) }], ctx())
  check("banner: 'both' after reading: popup gone, ticker keeps running", bb2.popups.length === 0 && bb2.ticker.some((t) => t.id === "b1"), bb2)
  check("validate: 'both' is accepted", validateNotice({ ...base, display: "both" }, SECTIONS, NOW).ok)
  check("state: 'both' stays active (still showing) after it is read", noticeState({ ...both, acknowledged_at: "x" }, ctx()) === "active")
  const b3 = buildAgentBanner([ticker, { ...popup, acknowledged_at: hoursFromNow(-1), block_calls: false }], ctx())
  check("banner: an acknowledged popup with no stop disappears", !b3.ticker.some((t) => t.id === "p1") && b3.popups.length === 0)
  const b4 = buildAgentBanner([{ ...ticker, ended_at: hoursFromNow(-1) }], ctx())
  check("banner: ended notices are gone", b4.ticker.length === 0 && b4.popups.length === 0)
  const b5 = buildAgentBanner([ticker, notice({ id: "t2", created_at: hoursFromNow(-1) })], ctx())
  check("banner: newest ticker first", b5.ticker[0].id === "t2")
  check("firstBlock: finds the stopping notice", firstBlock([ticker, popup], ctx())?.notice.id === "p1")
  check("state: ended / calls_off / read / active", noticeState({ ...ticker, ended_at: "x" }, ctx()) === "ended" && noticeState(popup, ctx()) === "calls_off" && noticeState({ ...popup, block_calls: false, acknowledged_at: "x" }, ctx()) === "read" && noticeState(ticker, ctx()) === "active")
}

// ── Script practice: matching ───────────────────────────────────────────────
const toks = (lines: string[]) => flatten(tokenizeScript(lines))
function read(lines: string[], spoken: string, now = 0) {
  return advance(startState(toks(lines)), splitSpoken(spoken), now)
}

{
  const t = tokenizeLine("Hey [Name]? It's rate-cons, FMCSA $799 — ok.")
  const by = (raw: string) => t.find((x) => x.raw === raw)!
  check("tokens: hyphen splits into pieces that still read as one word", t.some((x) => x.raw === "rate-" && !x.spaceAfter) && t.some((x) => x.raw === "cons," && x.spaceAfter))
  check("tokens: acronyms and numbers are soft, dashes are skipped", by("FMCSA").soft && by("$799").soft && by("—").skip && !by("Hey").soft)
  check("tokens: apostrophes kept (it's)", t.some((x) => x.norm === "it's"))
}
{
  const lines = ["Hi John, this is Alex with Loadlinkers.", "I saw your authority went active."]
  const full = scoreTranscript(lines, "hi john this is alex with loadlinkers i saw your authority went active")
  check("match: reading it all = 100%", full.accuracy === 1 && full.read === full.total, full)
  const ums = scoreTranscript(lines, "um hi hi john uh this is alex with loadlinkers okay i saw your authority went active")
  check("match: um / repeats are ignored", ums.accuracy === 1, ums)
  const skipLine = scoreTranscript(lines, "hi john this is alex with loadlinkers")
  check("match: stopping halfway scores low and fails", skipLine.accuracy < 0.7 && !passed(skipLine.accuracy), skipLine)
  const skipOne = scoreTranscript(lines, "hi john this is alex loadlinkers i saw your authority went active")
  check("match: skipping 1 of 13 words still passes (92%)", skipOne.skipped === 1 && passed(skipOne.accuracy), skipOne)
  const skipTwo = scoreTranscript(lines, "hi john this is alex loadlinkers i saw your went active")
  check("match: skipping 2 of 13 words is 84.6%, just under the 85% pass mark", skipTwo.skipped === 2 && !passed(skipTwo.accuracy), skipTwo)
  const merged = scoreTranscript(lines, "hi john this is alex with load linkers i saw your authority went active")
  check('match: "load linkers" counts as Loadlinkers', merged.accuracy === 1, merged)
  const wrong = scoreTranscript(lines, "banana pineapple quantum elephant giraffe")
  check("match: unrelated speech = ~0%", wrong.accuracy < 0.1, wrong)
  const fixed = scoreTranscript(lines, "hi john this is with loadlinkers alex i saw your authority went active")
  check("match: a skipped word said again a moment later is credited", fixed.accuracy > 0.9, fixed)
  check("match: plural/near spellings accepted (authorities, activ)", scoreTranscript(["authority active"], "authority actives").accuracy === 1)
}
{
  const lines = ["The call costs $799 per month for FMCSA brokers"]
  const s = scoreTranscript(lines, "the call costs seven ninety nine dollars per month for f m c s a brokers")
  check("match: numbers and acronyms spoken any way still count", s.accuracy === 1, s)
  const tail = scoreTranscript(["Thank you for calling 214."], "thank you for calling")
  check("match: a number at the very end counts once the word before is read", tail.accuracy === 1, tail)
}
{
  // Common words must not make the cursor jump far ahead.
  const lines = ["the cat sat on a mat by the door of the old house"]
  const st = read(lines, "the")
  check("match: 'the' matches the first 'the', not a later one", st.status[0] === "read" && st.pos === 1)
  const st2 = read(lines, "house")
  check("match: a far-ahead word is not accepted", st2.status.every((s) => s === "pending"))
}
{
  // Live view: interim words never change the committed state.
  const lines = ["good morning how are you today"]
  const committed = read(lines, "good morning")
  const live = advance(committed, splitSpoken("how are"), 1000)
  check("live: committed state is untouched by interim words", committed.pos === 2 && committed.status[2] === "pending")
  check("live: interim words advance the view", live.pos === 4 && live.status[2] === "read" && live.status[3] === "read")
}
{
  const lines = ["one two three four five six seven eight"]
  let st = startState(toks(lines))
  const words = ["one", "two", "three", "four", "five", "six", "seven", "eight"]
  words.forEach((w, i) => (st = advance(st, [w], i * 500)))
  const p = paceStats(st)
  check("pace: 8 words in 3.5s ~ 137 wpm, no long pauses", p.wpm !== null && p.wpm >= 130 && p.wpm <= 145 && p.longPauses === 0, p)
  let st2 = startState(toks(lines))
  words.forEach((w, i) => (st2 = advance(st2, [w], i * 500 + (i >= 4 ? 3000 : 0))))
  check("pace: a 3s gap is counted as a long pause", paceStats(st2).longPauses === 1)
  check("pace verdicts", paceVerdict(80) === "slow" && paceVerdict(140) === "good" && paceVerdict(220) === "fast")
  check("pace: too few words = no wpm", paceStats(read(lines, "one two")).wpm === null)
}
check("anti-cheat: 60 words in 10s (360 wpm) is rejected, 60 in 30s is fine", !plausibleReading(60, 10) && plausibleReading(60, 30) && !plausibleReading(10, 0))
check("summary: nothing read = 0, 0 total safe", summarize(startState([])).accuracy === 0)

// ── Script practice: the real script ─────────────────────────────────────────
{
  const sections = practiceSections("Ali Khan")
  const ids = sections.flatMap((s) => s.items.map((i) => i.id))
  check("units: written parts (text, email) are not practised", !sections.some((s) => s.id === "text" || s.id === "email"))
  check("units: item ids are unique and every item has lines", new Set(ids).size === ids.length && sections.every((s) => s.items.every((i) => i.lines.length > 0)))
  const allLines = sections.flatMap((s) => s.items.flatMap((i) => i.lines))
  const leftover = allLines.filter((l) => /\[[A-Za-z ]+\]/.test(l))
  check("units: every placeholder is filled with an example", leftover.length === 0, leftover.slice(0, 2))
  check("units: the agent's own name is used", allLines.some((l) => l.includes("Ali")))
  check("units: the demo and voicemail parts exist", sections.some((s) => s.id === "demo") && sections.some((s) => s.id === "voicemail"))

  // Every real item: reading its strict words aloud gets a pass; reading nothing doesn't.
  let allPass = true
  let nonePass = false
  for (const s of sections)
    for (const item of s.items) {
      const spoken = flatten(tokenizeScript(item.lines)).filter((t) => !t.skip && !t.soft).map((t) => t.norm).join(" ")
      if (!passed(scoreTranscript(item.lines, spoken).accuracy)) allPass = false
      if (passed(scoreTranscript(item.lines, "").accuracy)) nonePass = true
    }
  check("real script: reading every part aloud passes, silence never does", allPass && !nonePass)
}

// ── Mic rating ───────────────────────────────────────────────────────────────
check("mic rating: clear voice in a quiet room = good", rateMic({ speechDb: -20, noiseDb: -60, clippedFraction: 0 }).rating === "good")
check("mic rating: passes but marginal = okay", rateMic({ speechDb: -36, noiseDb: -58, clippedFraction: 0 }).rating === "okay")
check("mic rating: noisy room = poor with advice", (() => { const r = rateMic({ speechDb: -20, noiseDb: -30, clippedFraction: 0 }); return r.rating === "poor" && /noise/i.test(r.message) })())
check("mic rating: silent = poor", rateMic({ speechDb: -80, noiseDb: -90, clippedFraction: 0 }).rating === "poor")
check("live hint: silent / quiet / good / loud", liveMicHint(-70).hint === "silent" && liveMicHint(-45).hint === "quiet" && liveMicHint(-20).hint === "good" && liveMicHint(-3).hint === "loud")
check("meter: -60 → 0, 0 → 1", dbToMeter(-60) === 0 && dbToMeter(0) === 1 && dbToMeter(-30) === 0.5)

// ── Wiring and database rules ────────────────────────────────────────────────
const src = (p: string) => readFileSync(p, "utf8")
check("wiring: both call paths check the notice stop", /noticeBlockForUser/.test(src("app/(dashboard)/dialer-actions.ts")) && /noticeBlockForAgent/.test(src("app/(dashboard)/leads/[id]/call-actions.ts")))
{
  const sql = src("supabase/migrations/20261201000001_agent_notices_practice.sql")
  check("sql: RLS on all three tables", ["agent_notices", "notice_templates", "practice_attempts"].every((t) => sql.includes(`alter table public.${t} enable row level security`)))
  check("sql: agents can only SELECT their own notices and attempts (writes admin-only)", /agent_notices_select[\s\S]*agent_id = public\.current_agent_id\(\)/.test(sql) && /practice_attempts_select[\s\S]*agent_id = public\.current_agent_id\(\)/.test(sql) && (sql.match(/for all using \(public\.is_admin\(\)\) with check \(public\.is_admin\(\)\)/g) ?? []).length === 3)
  check("sql: templates are admin only", /notice_templates_admin_all/.test(sql) && !/notice_templates_select/.test(sql))
  check("sql: agents can't write their own mic results", /guard_agent_mic_columns/.test(sql) && /mic_checked_at is distinct from old/.test(sql) && /before update on public\.agents/.test(sql))
  check("sql: display allows ticker, popup and both", /check \(display in \('ticker', 'popup', 'both'\)\)/.test(src("supabase/migrations/20261201000002_notice_display_both.sql")))
  check("sql: a call stop must have an end (time or training)", /block_calls or block_until is not null or block_until_training/.test(sql.replace(/not /, "")) || /not block_calls or block_until is not null or block_until_training/.test(sql))
}
{
  const ack = src("app/(dashboard)/notices/actions.ts")
  check("ack: ownership is proven through RLS before the service-role update", /from\("agent_notices"\) as any\)\.select\("id"\)/.test(ack) && ack.indexOf('select("id")') < ack.indexOf("createAdminClient()"))
  const adm = src("app/(dashboard)/agents/notice-actions.ts")
  check("admin actions: every one checks admin in the DB", (adm.match(/adminDbOrNull\(\)/g) ?? []).length === 5)
  const pr = src("app/(dashboard)/practice/actions.ts")
  check("practice: score is computed on the server, plausibility enforced", /scoreTranscript\(/.test(pr) && /plausibleReading\(/.test(pr))
}

{
  // Disabling an agent must never lock the admin out (it happened once by mistake).
  const act = src("app/(dashboard)/agents/actions.ts")
  const toggle = act.slice(act.indexOf("export async function toggleAgentActive"), act.indexOf("export async function setAgentComp"))
  check(
    "toggleAgentActive: refuses to disable your own account or any admin, before banning",
    /if \(!active\)/.test(toggle) &&
      /own account/.test(toggle) &&
      /Admin accounts can't be disabled/.test(toggle) &&
      toggle.indexOf("Admin accounts can't be disabled") < toggle.indexOf("ban_duration"),
  )
}

console.log(failures ? `\n${failures} FAILED` : "\nAll passed")
process.exit(failures ? 1 : 0)
