// Admin only: Telnyx account balance in the top header, so the admin can see when
// calling/SMS credit is running low. Cached for 5 minutes (one Telnyx call per 5 min,
// not per page). Renders nothing if the key is missing or Telnyx doesn't answer.

import { Wallet } from "lucide-react"

const LOW_USD = 20
const CRITICAL_USD = 5

async function telnyxBalance(): Promise<{ balance: number; currency: string } | null> {
  const key = process.env.TELNYX_API_KEY
  if (!key) return null
  try {
    const res = await fetch("https://api.telnyx.com/v2/balance", {
      headers: { Authorization: `Bearer ${key}` },
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(4000),
    })
    if (!res.ok) return null
    const { data } = await res.json()
    const balance = Number(data?.available_credit ?? data?.balance)
    return Number.isFinite(balance) ? { balance, currency: data?.currency ?? "USD" } : null
  } catch {
    return null
  }
}

export async function TelnyxBalanceChip() {
  const b = await telnyxBalance()
  if (!b) return null

  const tone =
    b.balance < CRITICAL_USD
      ? "border-red-300 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300"
      : b.balance < LOW_USD
        ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-300"
        : "bg-card"
  const amount = b.balance.toLocaleString("en-US", { style: "currency", currency: b.currency })
  const hint = b.balance < LOW_USD ? " — low, top up soon" : ""

  return (
    <a
      href="https://portal.telnyx.com/"
      target="_blank"
      rel="noopener noreferrer"
      title={`Telnyx balance (calls + SMS): ${amount}${hint}. Updates every 5 minutes. Click to open Telnyx and top up.`}
      aria-label={`Telnyx balance ${amount}${hint}`}
      className={`ml-auto inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs shadow-sm transition-colors duration-150 hover:bg-muted ${tone}`}
    >
      <Wallet className="size-3.5" aria-hidden />
      <span className="hidden sm:inline text-muted-foreground">Telnyx balance</span>
      <span className="sm:hidden text-muted-foreground">Telnyx</span>
      <span className="font-semibold tabular-nums">{amount}</span>
      {b.balance < LOW_USD && <span className="font-medium">· low</span>}
    </a>
  )
}
