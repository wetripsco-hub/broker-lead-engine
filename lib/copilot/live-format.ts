// The three lines Claude writes for the live screen (SAY / ASK / MEANS), read while they
// are still arriving.

export interface LiveText {
  say: string
  ask: string
  means: string
}

const LABEL = /^\W*(say|ask|means)\W*:\s*(.*)$/i
// Start of a label that has not fully arrived yet: "A", "AS", "ASK", "**MEA".
const HALF_LABEL = /^\W*(s|sa|say|a|as|ask|m|me|mea|mean|means)\W*$/

const tidy = (s: string) => {
  const t = s.replace(/\*\*/g, "").trim().replace(/^["“](.*)["”]$/, "$1").replace(/^["“]/, "").trim()
  return /^[-–—.]?$/.test(t) ? "" : t
}

export function parseLive(text: string): LiveText {
  const raw = { say: "", ask: "", means: "" }
  let field: keyof LiveText | null = null
  const lines = text.split(/\r?\n/)
  lines.forEach((line, i) => {
    const m = line.match(LABEL)
    if (m) {
      field = m[1].toLowerCase() as keyof LiveText
      raw[field] = m[2]
    } else if (field && line.trim()) {
      if (i === lines.length - 1 && HALF_LABEL.test(line.toLowerCase()) && line === line.toUpperCase()) return
      raw[field] += ` ${line.trim()}`
    }
  })
  return { say: tidy(raw.say), ask: tidy(raw.ask), means: tidy(raw.means) }
}
