"use client"

import { useState, useTransition } from "react"
import { useRouter } from "next/navigation"
import { Star } from "lucide-react"
import { toast } from "sonner"
import { rateCall } from "@/app/(dashboard)/calls/rating-actions"

/** The admin's private 5-star rating for one call. Click a star to rate, click the same star again to clear. */
export function CallRating({ eventId, initialRating, initialNote }: { eventId: string; initialRating: number | null; initialNote: string | null }) {
  const router = useRouter()
  const [rating, setRating] = useState<number | null>(initialRating)
  const [hover, setHover] = useState<number | null>(null)
  const [note, setNote] = useState(initialNote ?? "")
  const [savedNote, setSavedNote] = useState(initialNote ?? "")
  const [showNote, setShowNote] = useState(!!initialNote)
  const [pending, start] = useTransition()

  function save(next: number | null, nextNote: string) {
    const prev = rating
    setRating(next)
    start(async () => {
      const r = await rateCall(eventId, next, nextNote)
      if (r.error) {
        setRating(prev)
        toast.error(r.error)
      } else {
        setSavedNote(nextNote)
        router.refresh()
      }
    })
  }

  const shown = hover ?? rating ?? 0
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="flex items-center gap-0.5" role="radiogroup" aria-label="Your rating of this call" onMouseLeave={() => setHover(null)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            type="button"
            role="radio"
            aria-checked={rating === n}
            aria-label={`${n} star${n === 1 ? "" : "s"}`}
            disabled={pending}
            onMouseEnter={() => setHover(n)}
            onClick={() => save(rating === n ? null : n, note)}
            className="p-0.5 disabled:opacity-60"
          >
            <Star className={`size-4 ${n <= shown ? "fill-amber-400 text-amber-400" : "text-muted-foreground/40"}`} />
          </button>
        ))}
      </div>
      <span className="text-xs text-muted-foreground">{rating ? `${rating}/5` : "Not rated"}</span>
      {rating && !showNote && (
        <button type="button" className="text-xs text-blue-600 hover:underline dark:text-blue-400" onClick={() => setShowNote(true)}>
          Add note
        </button>
      )}
      {showNote && rating && (
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => note !== savedNote && save(rating, note)}
          maxLength={500}
          placeholder="Note for yourself (agents can't see this)"
          aria-label="Private note on this call"
          className="h-7 min-w-0 flex-1 basis-56 rounded-md border bg-background px-2 text-xs"
        />
      )}
    </div>
  )
}
