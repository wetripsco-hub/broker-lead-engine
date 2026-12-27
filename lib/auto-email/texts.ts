// The words of the automatic emails, and reading what a broker wrote back. No network, no database.

/** Under every follow-up and AI answer. US law asks for the postal address and a way to stop. */
export const FOOTER = `Thanks,
LoadLinkers Team
30 N Gould St, Ste N, Sheridan, WY 82801, USA

If this isn't relevant, just reply "no" and I won't email again.`

export const withFooter = (body: string) => `${body.trim()}\n\n${FOOTER}`

/** One new reason to answer in each. The admin can change them in Settings > Auto email. */
export const DEFAULT_FOLLOW_UPS = [
  {
    days: 3,
    body: `Hi {{company_name}} team,

Following up on my note from the other day. The part most brokers ask about first is the marketplace.

You register your brokerage, a real person checks each freight agent, and we introduce you. The agents work under your authority and earn a share of the margin on the loads they bring, so there is no salary to pay.

Would meeting freight agents help you right now, or is something else more urgent?`,
  },
  {
    days: 4,
    body: `Hi {{company_name}} team,

One more idea, in case carrier calls take up your day.

Our AI Call Desk answers the carrier calls on your posted loads, day or night. It checks the carrier with FMCSA during the call and sends you the offer. Nothing is booked until you approve it.

How do you handle carrier calls today?`,
  },
  {
    days: 7,
    body: `Hi {{company_name}} team,

I don't want to fill your inbox, so this is my last note.

If you would like to meet freight agents, have your carrier calls answered, or run your loads in one place, you can see all of it at loadlinkers.co. You can also just reply here, and I will help you pick the right place to start.

I wish you a great year ahead.`,
  },
]

/** What the broker wrote themselves, without the emails quoted below it. */
export function ownWords(text: string): string {
  const cuts = [
    text.search(/(^|\n)[^\S\n]*On [^\n]{0,200}(\n[^\n]{0,200}){0,2}wrote:/),
    text.search(/(^|\n)[^\S\n]*-{2,}\s*(Original Message|Forwarded message)/i),
    text.search(/(^|\n)_{8,}\s*\n/),
    text.search(/(^|\n)From: [^\n]+\n(Sent|Date|To): /),
    text.search(/(^|\n)>/),
  ].filter((i) => i >= 0)
  return (cuts.length ? text.slice(0, Math.min(...cuts)) : text)
    .replace(/(^|\n)Sent from my [^\n]+/gi, "")
    .trim()
}

const STOP_ONLY =
  /^(please\s+)?(no|nope|nah|stop|unsubscribe|remove|remove me|no thanks?|no thank you|not interested|stop emailing( me| us)?|take me off( your| the)? list|remove me from( your| the)?( mailing| email)? list)(,?\s*(please|thanks?|thank you))?$/i

/** A plain "no" or "stop". Anything longer is read by the AI. */
export function saysStop(text: string): boolean {
  const firstLine = ownWords(text).split("\n").map((l) => l.trim()).find(Boolean) ?? ""
  const words = firstLine.replace(/^(hi|hello|hey)[\s,]+/i, "").replace(/[.!\s]+$/g, "").replace(/[.!]\s+/g, ", ")
  return STOP_ONLY.test(words)
}

/** An out-of-office message or another automatic answer. */
export function isAutomatic(subject: string | null, from: string): boolean {
  return (
    /^\s*(automatic reply|auto[- ]?reply|autoreply|auto[- ]?response|out of (the )?office|undeliverable|undelivered|delivery (status|failure)|mail delivery|returned mail)/i.test(subject ?? "") ||
    /(mailer-daemon|postmaster|no-?reply|do-?not-?reply|autoresponder)/i.test(from)
  )
}
