// Microphone check for agents: turns the measured levels into pass / fail and plain advice. Pure.
// Levels are dBFS (0 = loudest the browser can capture, -60 = near silence).

/** An agent must pass again after this many days. */
export const MIC_CHECK_VALID_DAYS = 7

export type MicIssue = "silent" | "quiet" | "loud" | "noisy"

export interface MicLevels {
  /** Level of the agent's voice while reading the sentence. */
  speechDb: number
  /** Level of the room while the agent stayed quiet. */
  noiseDb: number
  /** Share (0..1) of speech frames that hit the top of the range. */
  clippedFraction: number
}

export interface MicVerdict {
  pass: boolean
  issue: MicIssue | null
  message: string
}

export const MIC_MESSAGES: Record<MicIssue, string> = {
  silent: "We could not hear you. Choose the right microphone (a headset is best) and make sure it is not muted.",
  quiet: "Your voice is too quiet. Bring the microphone closer to your mouth or raise the input volume, then test again.",
  loud: "Your voice is too loud and breaks up. Lower the input volume or move the microphone back a little, then test again.",
  noisy: "There is too much background noise. Move to a quieter place or use a headset with a boom microphone, then test again.",
}

export function rmsToDb(rms: number): number {
  return rms > 1e-6 ? 20 * Math.log10(rms) : -120
}

export function judgeMic(l: MicLevels): MicVerdict {
  const fail = (issue: MicIssue): MicVerdict => ({ pass: false, issue, message: MIC_MESSAGES[issue] })
  if (!Number.isFinite(l.speechDb) || !Number.isFinite(l.noiseDb)) return fail("silent")
  if (l.speechDb < -55) return fail("silent")
  if (l.speechDb < -38) return fail("quiet")
  if (l.clippedFraction > 0.02) return fail("loud")
  if (l.noiseDb > -42 || l.speechDb - l.noiseDb < 18) return fail("noisy")
  return { pass: true, issue: null, message: "Your microphone sounds good." }
}

/** Per-frame RMS values (0..1) from the two phases of the test. */
export function levelsFromFrames(quietRms: number[], speechRms: number[], clippedFrames: number): MicLevels {
  const sorted = (a: number[]) => [...a].sort((x, y) => x - y)
  const pct = (a: number[], p: number) => (a.length ? sorted(a)[Math.min(a.length - 1, Math.floor(a.length * p))] : 0)
  // Noise: typical level of the quiet phase. Speech: the louder part of the speaking phase,
  // so pauses between words do not drag the number down.
  const noise = pct(quietRms, 0.5)
  const speech = pct(speechRms, 0.8)
  return {
    noiseDb: rmsToDb(noise),
    speechDb: rmsToDb(speech),
    clippedFraction: speechRms.length ? clippedFrames / speechRms.length : 0,
  }
}

export interface MicStatus {
  /** True when the agent has to take the test before calling. */
  blocked: boolean
  message: string | null
}

/**
 * `checkedAt`: undefined = the column is not in the database yet (no rule), null = never passed.
 * Admins are never blocked; callers check the role before using this.
 */
export function micStatus(checkedAt: string | null | undefined, now: Date): MicStatus {
  if (checkedAt === undefined) return { blocked: false, message: null }
  if (!checkedAt) return { blocked: true, message: "Test your microphone before calling. Open Mic check in the menu." }
  const ageDays = (now.getTime() - new Date(checkedAt).getTime()) / 86_400_000
  if (!(ageDays <= MIC_CHECK_VALID_DAYS)) return { blocked: true, message: "Your mic check has expired. Open Mic check in the menu and test again." }
  return { blocked: false, message: null }
}

// ── Rating (Good / Okay / Poor) and live hints ──────────────────────────────

export type MicRating = "good" | "okay" | "poor"

export const MIC_RATING_LABEL: Record<MicRating, string> = { good: "Good", okay: "Okay", poor: "Poor" }

/**
 * Poor = the pass/fail test fails. Good = comfortably loud, quiet room and no clipping.
 * Okay = passes but marginal (a headset or a quieter room would be better).
 */
export function rateMic(l: MicLevels): { rating: MicRating; message: string } {
  const verdict = judgeMic(l)
  if (!verdict.pass) return { rating: "poor", message: verdict.message }
  const margin = l.speechDb - l.noiseDb
  const good = l.speechDb >= -30 && l.speechDb <= -12 && margin >= 28 && l.clippedFraction <= 0.005
  return good
    ? { rating: "good", message: "Your microphone sounds clear. Good." }
    : { rating: "okay", message: "Your microphone works, but it is not ideal. A headset with a boom microphone in a quiet room would sound better to brokers." }
}

export type LiveMicHint = "silent" | "quiet" | "good" | "loud"

/** While the agent speaks: what the recent voice level (dBFS) says. */
export function liveMicHint(recentDb: number): { hint: LiveMicHint; message: string } {
  if (!Number.isFinite(recentDb) || recentDb < -55) return { hint: "silent", message: "We can't hear you. Check that your microphone is on and not muted." }
  if (recentDb < -38) return { hint: "quiet", message: "Too quiet. Move the microphone closer to your mouth." }
  if (recentDb > -8) return { hint: "loud", message: "Too loud. Move back a little or lower the input volume." }
  return { hint: "good", message: "Good level." }
}

/** Level of the bar for a dBFS value: -60 → 0, 0 → 1. */
export function dbToMeter(db: number): number {
  if (!Number.isFinite(db)) return 0
  return Math.max(0, Math.min(1, (db + 60) / 60))
}
