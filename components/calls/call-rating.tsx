"use client"

import { useState } from "react"
import { useRouter } from "next/navigation"
import { Star } from "lucide-react"
import { rateCall } from "@/app/(dashboard)/calls/rating-actions"

const WORDS = ["", "Very poor", "Poor", "Okay", "Good", "Excellent"]

/** The admin's private 5-star rating for one call. Tap a star to rate, tap the same star again to clear. */
export function CallRating({ eventId, initialRating, initialNote }: { eventId: string; initialRating: number | null; initialNote: string | null }) {
  const router = useRouter()
  const [rating, setRating] = useState<number | null>(initialRating)
  const [hover, setHover] = useState<number | null>(null)
  const [note, setNote] = useState(initialNote ?? "")
  const [savedNote, setSavedNote] = useState(initialNote ?? "")
  const [showNote, setShowNote] = useState(!!initialNote)
  const [saving, setSaving] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null)

  async function save(next: number | null, nextNote: string) {
    const prev = rating
    setRating(next)
    setSaving(true)
    setMsg(null)
    try {
      const r = await rateCall(eventId, next, nextNote)
      if (r.error) {
        setRating(prev)
        setMsg({ ok: false, text: `Could not save: ${r.error}` })
      } else {
        setSavedNote(nextNote)
        setMsg({ ok: true, text: next === null ? "Rating cleared" : "Saved" })
        router.refresh()
      }
    } catch (e) {
      setRating(prev)
      setMsg({ ok: false, text: `Could not save: ${e instanceof Error ? e.message : "unexpected error"}` })
    } finally {
      setSaving(false)
    }
  }

  const shown = hover ?? rating ?? 0
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-xs font-medium text-muted-foreground">Your rating:</span>
        <div className="flex items-center" role="radiogroup" aria-label="Your rating of this call" onMouseLeave={() => setHover(null)}>
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={rating === n}
              aria-label={`${n} star${n === 1 ? "" : "s"}`}
              title={`${n} – ${WORDS[n]}`}
              onMouseEnter={() => setHover(n)}
              onClick={() => void save(rating === n ? null : n, note)}
              className="cursor-pointer rounded p-1 hover:bg-muted"
            >
              <Star className={`size-6 ${n <= shown ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40"}`} />
            </button>
          ))}
        </div>
        <span className="text-xs text-muted-foreground">{saving ? "Saving…" : rating ? `${rating}/5 – ${WORDS[rating]}` : "Not rated – tap a star"}</span>
        {rating && !showNote && (
          <button type="button" className="text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => setShowNote(true)}>
            Add note
          </button>
        )}
        {showNote && rating && (
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            onBlur={() => note !== savedNote && void save(rating, note)}
            maxLength={500}
            placeholder="Note for yourself (agents can't see this)"
            aria-label="Private note on this call"
            className="h-7 min-w-0 flex-1 basis-56 rounded-md border bg-background px-2 text-xs"
          />
        )}
      </div>
      {msg && <p className={`text-xs ${msg.ok ? "text-emerald-600" : "text-red-600"}`}>{msg.text}</p>}
    </div>
  )
}
