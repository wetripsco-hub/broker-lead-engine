import { notFound, redirect } from "next/navigation"
import Link from "next/link"
import { createClient } from "@/lib/supabase/server"
import { createAdminClient } from "@/lib/supabase/admin"
import { isAdminInDb } from "@/lib/voice-agents/admin-check"
import { emailFor, phoneFor, timezonePhone } from "@/lib/mask"
import { getAgentCallState } from "@/lib/agent-call-rules"
import { getAgentTimezone, getRequestLocation } from "@/lib/timezone/viewer-timezone"
import { AGENT_TZ } from "@/lib/timezone/broker-time"
import { AgentCallBanner } from "@/components/leads/agent-call-banner"
import { StageSelector } from "@/components/leads/stage-selector"
import { StageBadge } from "@/components/leads/stage-badge"
import { CallbackBadge } from "@/components/leads/callback-badge"
import { getOpenCallbacks } from "@/lib/callbacks/badge"
import { NotesEditor } from "@/components/leads/notes-editor"
import { AssignedAgentSelector } from "@/components/leads/assigned-agent-selector"
import { EmailCompose } from "@/components/leads/email-compose"
import { FollowUpBanner } from "@/components/leads/follow-up-banner"
import { AiCallControls } from "@/components/leads/ai-call-controls"
import { LeadAdminActions } from "@/components/leads/lead-admin-actions"
import { FavoriteButton } from "@/components/leads/favorite-button"
import { getFollowUps } from "@/lib/follow-up/query"
import { formatPhoneDisplay, isValidPhone, toE164 } from "@/lib/phone"
import { voiceNumberFor } from "@/lib/campaigns"
import { loadAiCallSettings } from "@/lib/voice-agents/settings"
import { isTestModeExempt } from "@/lib/voice-agents/gate"
import { isOnDncList } from "@/lib/dnc"
import { StopCallsButton } from "@/components/dnc/stop-calls-button"
import { CallButton } from "@/components/leads/call-button"
import { LocalTimeCard } from "@/components/leads/local-time-card"
import { SmsThread } from "@/components/leads/sms-thread"
import { buildSmsTemplates } from "@/lib/sms-templates"
import { CallScriptPanel } from "@/components/leads/call-script-panel"
import { evaluateSmsPermission } from "@/lib/sms-permission"
import { OutreachTimeline } from "@/components/leads/outreach-timeline"
import { AskSupportButton } from "@/components/leads/ask-support-button"
import { ArrowLeft, Mail, Phone, MapPin, Calendar, Hash, User } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import type { LeadStage } from "@/types/database"

const MC_STATUS_STYLES: Record<string, string> = {
  active: "border-green-600/30 bg-green-600/10 text-green-700 dark:text-green-400",
  pending: "border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-400",
  rejected: "border-destructive/30 bg-destructive/10 text-destructive",
  withdrawn: "border-destructive/30 bg-destructive/10 text-destructive",
}

function McStatusBadge({ status }: { status: string | null }) {
  if (!status) return null
  const style = MC_STATUS_STYLES[status.toLowerCase()] ?? "border-border bg-muted text-muted-foreground"
  return (
    <span className={`rounded-full border px-2 py-0.5 text-xs font-medium capitalize ${style}`}>
      MC {status}
    </span>
  )
}

function InfoRow({
  icon: Icon,
  label,
  value,
}: {
  icon: React.ElementType
  label: string
  value: string | null | undefined
}) {
  if (!value) return null
  return (
    <div className="flex items-start gap-2.5 text-sm">
      <Icon className="size-3.5 mt-0.5 text-muted-foreground shrink-0" />
      <div>
        <span className="text-muted-foreground text-xs">{label} </span>
        <span>{value}</span>
      </div>
    </div>
  )
}

export default async function LeadDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")

  // From the database, never the browser. Agents get masked contact data and
  // the agent call rules; the admin sees everything exactly as before.
  const isAdmin = await isAdminInDb(createAdminClient(), user.id)
  const mask = !isAdmin

  type LeadDetail = {
    id: string
    stage: LeadStage
    notes: string | null
    assigned_agent_id: string | null
    created_at: string
    brokers: {
      id: string
      mc_number: string | null
      dot_number: string | null
      company_name: string | null
      dba_name: string | null
      contact_name: string | null
      email: string | null
      business_email: string | null
      phone: string | null
      address_line1: string | null
      city: string | null
      state: string | null
      zip: string | null
      authority_status: string | null
      usdot_status: string | null
      mc_status: string | null
      authority_type: "property" | "household_goods" | null
      registration_date: string | null
    } | null
    agents: { id: string; name: string } | null
    campaigns: { id: string; name: string; caller_number: string | null; script: string | null; is_default: boolean } | null
  }

  const { data: leadRaw } = await supabase
    .from("leads")
    .select(`
      id, stage, notes, assigned_agent_id, created_at,
      campaigns ( id, name, caller_number, script, is_default ),
      brokers (
        id, mc_number, dot_number, company_name, dba_name, contact_name,
        email, business_email, phone, address_line1, city, state, zip,
        authority_status, usdot_status, mc_status, authority_type,
        registration_date
      ),
      agents ( id, name )
    `)
    .eq("id", id)
    .maybeSingle()

  if (!leadRaw) notFound()
  const lead = leadRaw as unknown as LeadDetail

  const b = lead.brokers
  const agent = lead.agents

  const { data: officialsRaw } = b
    ? await supabase
        .from("broker_officials")
        .select("id, official_name, title, telephone, email")
        .eq("broker_id", b.id)
        .order("created_at", { ascending: true })
    : { data: null }
  const officials = (officialsRaw ?? []) as Array<{
    id: string
    official_name: string
    title: string | null
    telephone: string | null
    email: string | null
  }>

  // Fetch agent record for the current user (needed for outreach logging)
  const { data: myAgentRaw } = await supabase
    .from("agents")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle()
  const myAgent = myAgentRaw as { id: string; name: string; sms_enabled?: boolean } | null

  // Email templates (for compose dialog)
  const { data: templatesRaw } = await supabase
    .from("email_templates")
    .select("id, name, subject, body, type")
    .order("created_at", { ascending: true })
  const templates = (templatesRaw ?? []) as Array<{
    id: string; name: string; subject: string; body: string; type: "initial" | "follow_up"
  }>

  // Agent list for the assignment dropdown — admin only
  let allAgents: Array<{ id: string; name: string }> = []
  if (isAdmin) {
    const { data: agentsRaw } = await supabase
      .from("agents")
      .select("id, name")
      .eq("active", true)
      .order("name", { ascending: true })
    allAgents = (agentsRaw ?? []) as Array<{ id: string; name: string }>
  }

  // Outreach events for this lead (all channels for timeline; newest first)
  const { data: eventsRaw } = await supabase
    .from("outreach_events")
    .select("id, channel, status, message_body, recording_url, recording_path, direction, occurred_at, opened_at, open_count, clicked_at, click_count, subject, from_email, transcript, ai_summary, follow_up_date, agents ( name )")
    .eq("lead_id", lead.id)
    .order("occurred_at", { ascending: false })
  let events = (eventsRaw ?? []) as any[]

  // AI-calling data is read in separate queries on purpose: if the AI-calling
  // migration hasn't been applied yet these simply return nothing and the page
  // keeps working without the AI Call button's data.
  const [{ data: aiFlagsRaw }, { data: aiEventsRaw }, { data: aiEnabledRaw }] = await Promise.all([
    (supabase.from("leads") as any)
      .select("ai_call_consent, ai_call_consent_source, ai_call_consent_at, do_not_call, sms_consent_at, sms_consent_source")
      .eq("id", lead.id)
      .maybeSingle(),
    (supabase.from("outreach_events") as any)
      .select("id, call_status, sentiment, disposition, duration_seconds, cost_usd, ai_callback_time, ai_summary, follow_up_date, transcript, recording_url")
      .eq("lead_id", lead.id)
      .eq("channel", "ai_call"),
    (supabase.from("app_settings") as any).select("value").eq("key", "ai_calling_enabled").maybeSingle(),
  ])
  const aiFlags = (aiFlagsRaw ?? {}) as {
    ai_call_consent?: boolean
    ai_call_consent_source?: string | null
    ai_call_consent_at?: string | null
    do_not_call?: boolean
    sms_consent_at?: string | null
    sms_consent_source?: string | null
  }
  // Blocked by this lead's flag, or because the number is on the Do Not Call list.
  const doNotCall = aiFlags.do_not_call === true || (await isOnDncList(b?.phone))
  const aiExtra = new Map(((aiEventsRaw ?? []) as any[]).map((e) => [e.id, e]))
  events = events.map((e) => (aiExtra.has(e.id) ? { ...e, ...aiExtra.get(e.id) } : e))
  // Agents: no AI calls in the timeline (AI calling is admin-only) and no
  // sender addresses.
  if (mask) events = events.filter((e) => e.channel !== "ai_call").map((e) => ({ ...e, from_email: emailFor(true, e.from_email) }))
  const latestAiCall = events.find((e) => e.channel === "ai_call")
  const aiEnabled = (aiEnabledRaw as { value: unknown } | null)?.value === true
  const aiSettings = await loadAiCallSettings(supabase)
  const aiTo = toE164(b?.phone)

  // SMS events in chronological order for thread view
  const smsEvents = (eventsRaw ?? [])
    .filter((e: any) => e.channel === "sms")
    .reverse() as Array<{
    id: string
    direction: "inbound" | "outbound"
    message_body: string | null
    status: string
    occurred_at: string
    agents: { name: string } | null
  }>

  // Who may text this lead: admins anyone (except do-not-call), agents only with recorded permission
  // or when the person texted first. The server action enforces the same rules.
  const smsDecision = evaluateSmsPermission({
    isAdmin,
    doNotCall,
    hasSmsConsent: !!aiFlags.sms_consent_at,
    hasInbound: smsEvents.some((e) => e.direction === "inbound"),
    // Only an explicit false blocks (column missing = old behaviour).
    agentSmsEnabled: myAgent?.sms_enabled !== false,
  })

  // Callback number set by an admin in Settings, for the call script's [number] / [Phone].
  // Unset: our outbound caller ID, which is the number brokers call back on anyway.
  const { data: cbRaw } = await (supabase.from("app_settings") as any).select("value").eq("key", "callback_phone").maybeSingle()
  const cbValue = (cbRaw as { value: unknown } | null)?.value
  const callbackPhone =
    typeof cbValue === "string" && cbValue
      ? formatPhoneDisplay(cbValue)
      : voiceNumberFor(lead.campaigns)
        ? formatPhoneDisplay(voiceNumberFor(lead.campaigns))
        : null
  // This lead's campaign: the number its calls go out from and its own script (none = Loadlinkers').
  const callerNumber = voiceNumberFor(lead.campaigns)
  // Another brand's campaign never falls back to the Loadlinkers script: no text yet = a notice.
  const campaignScript =
    lead.campaigns && !lead.campaigns.is_default ? (lead.campaigns.script ?? "") : (lead.campaigns?.script ?? null)

  const followUp = (await getFollowUps(supabase, lead.id))[lead.id]
  const openCallback = (await getOpenCallbacks(supabase, lead.id))[lead.id] ?? null
  // Personal star; if the favorites migration isn't run yet this is simply empty.
  const { data: favRow } = await (supabase.from("lead_favorites") as any).select("lead_id").eq("lead_id", lead.id).maybeSingle()
  const isFavorite = !!favRow
  // Events are newest-first, so the first sent outbound email is the latest.
  const previousSubject =
    events.find((e) => e.channel === "email" && e.direction === "outbound" && e.status !== "failed" && e.status !== "pending")
      ?.subject ?? null

  // Agents only: what the Call button and the cooldown banner start with.
  const agentCallState =
    mask && myAgent ? await getAgentCallState(myAgent.id, lead.id, { state: b?.state ?? null, phone: b?.phone ?? null }) : null
  // The viewer's own clock: the agent's IP zone, PKT for the admin (display only).
  const viewerTz = agentCallState?.viewerTz ?? (mask && myAgent ? await getAgentTimezone(myAgent.id) : AGENT_TZ)
  // Admin only: an extra "Your current time" line for wherever they open the page from.
  // Their own times and reports stay PKT.
  const adminLocation = isAdmin ? await getRequestLocation() : null
  // Shown on screen. For agents these are masked; the real number only goes
  // to the dialer to be dialled, never rendered.
  const shownPhone = phoneFor(mask, b?.phone)
  const shownEmail = emailFor(mask, b?.email)

  const mergeVars = {
    company_name: b?.company_name ?? "",
    contact_name: b?.contact_name ?? b?.company_name ?? "",
    mc_number:    b?.mc_number ?? "",
    state:        b?.state ?? "",
    city:         b?.city ?? "",
    agent_name:   myAgent?.name ?? "",
  }

  return (
    <div className="p-3 sm:p-6 max-w-5xl mx-auto space-y-6">
      {/* Back + header */}
      <div>
        <Link
          href="/leads"
          className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground mb-3"
        >
          <ArrowLeft className="size-3.5" />
          Back to leads
        </Link>
        {/* Title row, then the actions on their own row when they don't fit beside it. */}
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
          <div className="min-w-0 flex-1 basis-72">
            <h1 className="flex items-start gap-1.5 text-2xl font-semibold tracking-tight">
              <FavoriteButton leadId={lead.id} favorite={isFavorite} size="md" className="mt-1 -ml-1" />
              <span>{b?.company_name ?? "Unknown broker"}</span>
            </h1>
            {b?.dba_name && (
              <p className="text-sm text-muted-foreground mt-0.5">dba {b.dba_name}</p>
            )}
            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
              <span className="text-sm text-muted-foreground font-mono">
                {b?.mc_number ? `MC-${b.mc_number}` : b?.dot_number ? `DOT-${b.dot_number}` : "—"}
              </span>
              <McStatusBadge status={b?.mc_status ?? null} />
              {openCallback && <CallbackBadge status={openCallback.status} />}
              {lead.campaigns && !lead.campaigns.is_default && (
                <span className="rounded-full border border-violet-300 bg-violet-100 px-2 py-0.5 text-xs font-medium text-violet-700 dark:border-violet-800 dark:bg-violet-900/40 dark:text-violet-300">
                  {lead.campaigns.name}
                </span>
              )}
              {b?.usdot_status && (
                <span className="text-xs text-muted-foreground">
                  USDOT {b.usdot_status}
                </span>
              )}
            </div>
          </div>
          <div className="flex flex-wrap items-start gap-2">
            {isAdmin ? (
              <CallButton
                leadId={lead.id}
                agentId={myAgent?.id ?? ""}
                brokerPhone={b?.phone ?? null}
                brokerName={b?.company_name ?? null}
                brokerState={b?.state ?? null}
                contactName={b?.contact_name ?? null}
                agentName={myAgent?.name ?? null}
                callbackPhone={callbackPhone}
                callerNumber={callerNumber}
                campaignScript={campaignScript}
                doNotCall={doNotCall}
              />
            ) : (
              <CallButton
                leadId={lead.id}
                agentId={myAgent?.id ?? ""}
                // Dial number only (E.164, never rendered); the screen gets `displayPhone`.
                brokerPhone={b?.phone ? (toE164(b.phone) ?? "invalid") : null}
                brokerName={b?.company_name ?? null}
                brokerState={b?.state ?? null}
                contactName={b?.contact_name ?? null}
                agentName={myAgent?.name ?? null}
                callbackPhone={callbackPhone}
                callerNumber={callerNumber}
                campaignScript={campaignScript}
                doNotCall={doNotCall}
                agentRules={{ initialState: agentCallState, displayPhone: shownPhone }}
              />
            )}
            <EmailCompose
              leadId={lead.id}
              brokerEmail={shownEmail}
              templates={templates}
              mergeVars={mergeVars}
            />
            {!isAdmin && (
              <AskSupportButton leadId={lead.id} companyName={b?.company_name ?? null} />
            )}
            {isAdmin && <AiCallControls
              leadId={lead.id}
              brokerName={b?.company_name ?? null}
              brokerState={b?.state ?? null}
              brokerPhone={b?.phone ?? null}
              isAdmin={isAdmin}
              aiEnabled={aiEnabled}
              consent={{
                granted: aiFlags.ai_call_consent === true,
                source: aiFlags.ai_call_consent_source ?? null,
                at: aiFlags.ai_call_consent_at ?? null,
              }}
              doNotCall={doNotCall}
              latestCallStatus={latestAiCall?.call_status ?? null}
              latestCallAt={latestAiCall?.occurred_at ?? null}
              testHoursExempt={isTestModeExempt(aiSettings, aiTo)}
              canOverrideHours={isAdmin && aiSettings.allowAdminHoursOverride}
            />}
            <span className="mx-1 hidden h-8 w-px bg-border sm:block" aria-hidden />
            {isAdmin ? (
              <StageSelector leadId={lead.id} stage={lead.stage} />
            ) : (
              <StageBadge stage={lead.stage} />
            )}
            {isAdmin && <StopCallsButton leadId={lead.id} stopped={doNotCall} name={b?.company_name ?? "this lead"} />}
            {/* Admin only: any admin can edit or delete. The server re-checks the role in the database. */}
            {isAdmin && b && (
              <LeadAdminActions
                leadId={lead.id}
                eventCount={events.length}
                broker={{
                  company_name: b.company_name,
                  contact_name: b.contact_name,
                  email: b.email,
                  phone: b.phone,
                  address_line1: b.address_line1,
                  city: b.city,
                  state: b.state,
                  zip: b.zip,
                  mc_number: b.mc_number,
                  dot_number: b.dot_number,
                }}
              />
            )}
          </div>
        </div>
      </div>

      {mask && <AgentCallBanner leadId={lead.id} initialState={agentCallState} />}

      {followUp?.due && (
        <FollowUpBanner
          leadId={lead.id}
          days={followUp.days}
          followUpCount={followUp.followUpCount}
          previousSubject={previousSubject}
          brokerEmail={shownEmail}
          templates={templates}
          mergeVars={mergeVars}
        />
      )}

      <div className="grid grid-cols-1 md:grid-cols-[1fr_300px] gap-6">
        {/* Left column */}
        <div className="space-y-6">
          {/* FMCSA Profile */}
          <section>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
              FMCSA Profile
            </h2>
            <div className="rounded-lg border bg-card p-4 space-y-2.5">
              <InfoRow icon={Hash}     label="MC#"        value={b?.mc_number ? `MC-${b.mc_number}` : null} />
              <InfoRow icon={Hash}     label="DOT#"       value={b?.dot_number} />
              <InfoRow icon={User}     label="Contact"    value={b?.contact_name} />
              <InfoRow
                icon={Phone}
                label="Phone"
                value={b?.phone ? `${mask ? shownPhone : formatPhoneDisplay(b.phone)}${isValidPhone(b.phone) ? "" : "  (invalid phone number)"}` : null}
              />
              <InfoRow icon={Mail}     label="Email"      value={shownEmail} />
              <InfoRow
                icon={MapPin}
                label="Address"
                value={[b?.address_line1, b?.city, b?.state, b?.zip].filter(Boolean).join(", ") || null}
              />
              <InfoRow icon={Calendar} label="Registered" value={b?.registration_date} />
              <InfoRow
                icon={Hash}
                label="Authority"
                value={
                  b?.authority_type === "household_goods"
                    ? "Broker of Household Goods"
                    : b?.authority_type === "property"
                      ? "Broker of Property"
                      : null
                }
              />
              {b?.authority_status && (
                <div className="flex items-center gap-2 pt-1">
                  <Badge variant="outline" className="text-xs">
                    {b.authority_status}
                  </Badge>
                </div>
              )}
            </div>
          </section>

          {/* Company officials */}
          {officials.length > 0 && (
            <section>
              <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
                Company Officials
              </h2>
              <div className="rounded-lg border bg-card divide-y">
                {officials.map((o) => (
                  <div key={o.id} className="flex items-center gap-3 px-4 py-2.5 text-sm flex-wrap">
                    <User className="size-3.5 text-muted-foreground shrink-0" />
                    <span className="font-medium">{o.official_name}</span>
                    {o.title && (
                      <span className="text-xs text-muted-foreground capitalize">
                        {o.title.toLowerCase()}
                      </span>
                    )}
                    <span className="flex-1" />
                    {o.telephone && (
                      <span className="text-xs text-muted-foreground font-mono">
                        {mask ? phoneFor(true, o.telephone) : formatPhoneDisplay(o.telephone)}
                      </span>
                    )}
                    {o.email && mask && (
                      <span className="text-xs text-muted-foreground">{emailFor(true, o.email)}</span>
                    )}
                    {o.email && !mask && (
                      <a
                        href={`mailto:${o.email}`}
                        className="text-xs text-muted-foreground hover:text-foreground underline"
                      >
                        {o.email}
                      </a>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Call script (collapsed until opened) */}
          <CallScriptPanel
            variant="page"
            contactName={b?.contact_name ?? null}
            agentName={myAgent?.name ?? null}
            callbackPhone={callbackPhone}
            campaignScript={campaignScript}
          />

          {/* Outreach timeline */}
          <section>
            <h2 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground mb-3">
              Outreach Timeline
            </h2>
            <OutreachTimeline events={events} />
          </section>

          {/* SMS Thread */}
          <SmsThread
            leadId={lead.id}
            brokerPhone={shownPhone}
            phoneMasked={mask}
            brokerName={b?.company_name ?? null}
            templates={buildSmsTemplates({ contactName: b?.contact_name ?? null, agentName: myAgent?.name ?? null })}
            canSend={smsDecision.allowed}
            blockedReason={smsDecision.allowed ? null : smsDecision.reason}
            smsConsentAt={aiFlags.sms_consent_at ?? null}
            contactName={b?.contact_name ?? null}
            agentName={myAgent?.name ?? null}
            callbackPhone={callbackPhone}
            initialEvents={smsEvents}
          />
        </div>

        {/* Right column */}
        <div className="space-y-4">
          <LocalTimeCard
            state={b?.state ?? null}
            phone={mask ? timezonePhone(shownPhone) : (b?.phone ?? null)}
            viewerTz={viewerTz}
            isAgent={mask}
            adminLocation={adminLocation}
          />

          {/* Assignment */}
          <div className="rounded-lg border bg-card p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              Assigned to
            </p>
            {isAdmin ? (
              <AssignedAgentSelector
                leadId={lead.id}
                assignedAgentId={lead.assigned_agent_id}
                agents={allAgents}
              />
            ) : (
              <p className="text-sm">
                {agent?.name ?? (
                  <span className="italic text-muted-foreground">Unassigned</span>
                )}
              </p>
            )}
          </div>

          {/* Notes */}
          <div className="rounded-lg border bg-card p-4">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">
              Notes
            </p>
            <NotesEditor leadId={lead.id} initialNotes={lead.notes} />
          </div>

          {/* Meta */}
          <div className="rounded-lg border bg-card p-4 text-xs text-muted-foreground space-y-1">
            <p>Lead created: {new Date(lead.created_at).toLocaleDateString()}</p>
          </div>
        </div>
      </div>
    </div>
  )
}
