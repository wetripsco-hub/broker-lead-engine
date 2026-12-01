import { createClient } from "@/lib/supabase/server"
import { MicCheck } from "@/components/mic/mic-check"
import { MIC_CHECK_VALID_DAYS, MIC_RATING_LABEL, micStatus, type MicRating } from "@/lib/mic/check"

export default async function MicCheckPage() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const { data: agentRaw } = user
    ? await (supabase.from("agents") as any).select("*").eq("user_id", user.id).maybeSingle()
    : { data: null }
  const agent = agentRaw as { mic_checked_at?: string | null; mic_rating?: string | null } | null
  const status = micStatus(agent?.mic_checked_at, new Date())
  const passedOn = agent?.mic_checked_at
    ? new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" }).format(new Date(agent.mic_checked_at))
    : null

  return (
    <div className="mx-auto max-w-2xl space-y-5 p-3 sm:p-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Mic check</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Brokers must hear you clearly. Test your microphone before you call. A pass is valid for {MIC_CHECK_VALID_DAYS} days.
        </p>
      </div>

      {passedOn && !status.blocked && (
        <p className="rounded-md border border-green-600/30 bg-green-50 px-3 py-2 text-sm text-green-800 dark:bg-green-950/30 dark:text-green-300">
          You passed on {passedOn} (Pakistan time). You can call.{agent?.mic_rating && (agent.mic_rating === "good" || agent.mic_rating === "okay" || agent.mic_rating === "poor") && ` Microphone quality: ${MIC_RATING_LABEL[agent.mic_rating as MicRating]}.`}
        </p>
      )}
      {status.blocked && (
        <p className="rounded-md border border-amber-500/40 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200">
          {status.message?.replace(" Open Mic check in the menu.", "")} Calling is switched off until you pass.
        </p>
      )}

      <MicCheck />

      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        <li>Use a headset with a microphone, not the laptop speaker and mic.</li>
        <li>Sit in a quiet place. Close windows and turn off fans and TV.</li>
        <li>Keep the microphone about two fingers from your mouth.</li>
      </ul>
    </div>
  )
}
