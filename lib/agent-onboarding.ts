// Pure helpers for onboarding a signed agent: login ID, temporary password, the credentials email.

export const LOGIN_DOMAIN = "loadlinkers.co"
export const PORTAL_URL = "https://sell.loadlinkers.co"

export const MIN_LEADS = 0
export const MAX_LEADS = 200
export const DEFAULT_LEADS = 10

/** Name of the template (Recruiter > Templates) that overrides the built-in wording. */
export const CREDENTIALS_TEMPLATE_NAME = "credentials"

/** "Ali.Khan+x@gmail.com" -> "ali.khan@loadlinkers.co": the part before the @, on the Loadlinkers domain. */
export function loginIdFor(email: string, suffix = 0): string {
  const local = (email.split("@")[0] ?? "").toLowerCase().split("+")[0].replace(/[^a-z0-9._-]/g, "").replace(/^[._-]+|[._-]+$/g, "")
  const base = local.length >= 2 ? local : "agent"
  return `${base}${suffix > 0 ? suffix : ""}@${LOGIN_DOMAIN}`
}

const PASSWORD_CHARS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789" // no 0/O/1/l/I

/** A random temporary password (12 characters, no look-alike letters). */
export function generatePassword(length = 12): string {
  const out: string[] = []
  const buf = new Uint32Array(length * 2)
  crypto.getRandomValues(buf)
  // Rejection sampling so every character is equally likely.
  const limit = Math.floor(0x100000000 / PASSWORD_CHARS.length) * PASSWORD_CHARS.length
  for (let i = 0; i < buf.length && out.length < length; i++) if (buf[i] < limit) out.push(PASSWORD_CHARS[buf[i] % PASSWORD_CHARS.length])
  while (out.length < length) out.push(PASSWORD_CHARS[Math.floor(Math.random() * PASSWORD_CHARS.length)])
  return out.join("")
}

export function validateLeadCount(n: unknown): { ok: true; value: number } | { ok: false; error: string } {
  if (typeof n !== "number" || !Number.isInteger(n) || n < MIN_LEADS || n > MAX_LEADS) {
    return { ok: false, error: `Leads must be a whole number from ${MIN_LEADS} to ${MAX_LEADS}.` }
  }
  return { ok: true, value: n }
}

export function validatePassword(p: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof p !== "string" || p.length < 8 || p.length > 72) return { ok: false, error: "The temporary password must be 8 to 72 characters." }
  if (/\s/.test(p)) return { ok: false, error: "The password cannot contain spaces." }
  return { ok: true, value: p }
}

export const DEFAULT_CREDENTIALS_SUBJECT = "Welcome to Loadlinkers - your agent account is active"

// The owner's wording. {{leads_block}} disappears when no leads are assigned.
export const DEFAULT_CREDENTIALS_BODY = `Hi {{first_name}},
Welcome to the Loadlinkers team! Your agent account is now active.

Login details

* Portal: {{portal_url}}
* Login ID: {{login_id}}
* Temporary password: {{password}}

Please change your password after your first login.
{{leads_block}}
Calling rules

* Call only between 8 AM and 6 PM broker time, Monday to Friday.
* Up to 40 calls per hour.
* SMS only after the broker has agreed.

Feedback
Please share feedback on the leads you call (for example, wrong numbers, interested brokers, or not-interested replies). This helps us improve your lead quality.

Payouts
Commissions are paid on the 15th of each month. {{payout_line}}

If you have any issue logging in, reply to this email.

Regards,
Loadlinkers Team
`
export interface CredentialsVars {
  name: string
  loginId: string
  password: string
  leads: number
  /** The country they signed with. */
  country?: string
}

/** Nigeria is paid by bank transfer only; everyone else picks a method in the portal. */
export function payoutLineFor(country: string | undefined): string {
  return /^\s*nigeria\s*$/i.test(country ?? "")
    ? "Payouts to Nigeria are made by bank transfer, and you enter your bank details in the portal."
    : "You enter your payment details in the agent portal."
}

const firstNameOf = (name: string) => name.trim().split(/\s+/)[0] || "there"

/** Fills {{first_name}}, {{name}}, {{login_id}}, {{password}}, {{portal_url}}, {{leads}}, {{leads_block}}, {{payout_line}}. */
export function renderCredentialsEmail(text: string, v: CredentialsVars): string {
  const leadsBlock =
    v.leads > 0
      ? `\nYour starting leads\n${v.leads} lead${v.leads === 1 ? " has" : "s have"} been assigned to your account. You can see them in your dashboard after logging in.\n`
      : ""
  const map: Record<string, string> = {
    first_name: firstNameOf(v.name),
    name: v.name.trim() || "there",
    login_id: v.loginId,
    password: v.password,
    portal_url: PORTAL_URL,
    leads: String(v.leads),
    leads_block: leadsBlock,
    payout_line: payoutLineFor(v.country),
  }
  return text
    .replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (m, k: string) => (k.toLowerCase() in map ? map[k.toLowerCase()] : m))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
}

/** Random pick of up to n items (Fisher-Yates on a copy). */
export function pickRandom<T>(items: T[], n: number): T[] {
  const a = items.slice()
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a.slice(0, Math.max(0, n))
}
