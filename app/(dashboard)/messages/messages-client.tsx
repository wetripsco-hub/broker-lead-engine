"use client"

import { HoverPrefetchLink } from "@/components/hover-prefetch-link"

import { useEffect, useMemo, useRef, useState } from "react"
import { Search, Send, UserPlus, MessageSquare, ArrowLeft, ChevronDown } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import { toast } from "sonner"
import { createClient } from "@/lib/supabase/client"
import { sendInboxSms, markConversationRead, addNumberAsLead, fetchAgentSmsInbox } from "./actions"
import { useVisibleInterval } from "@/hooks/use-visible-interval"

const CHAR_LIMIT = 160

interface RawEvent {
  id: string
  lead_id: string | null
  direction: "inbound" | "outbound"
  message_body: string | null
  status: string
  occurred_at: string
  from_number: string | null
  to_number: string | null
  read_at: string | null
  /** Who sent it (outbound) — admins only. */
  agent_id?: string | null
  agents?: { name: string } | null
  leads: {
    id: string
    brokers: { company_name: string; contact_name: string | null; phone: string | null } | null
  } | null
  /** Agents only: conversations group by lead, because their numbers are masked. */
  conv_key?: string | null
}

interface Conversation {
  /** The real number for the admin; "lead:<id>" for agents. */
  number: string
  /** What is shown (masked for agents). */
  displayNumber: string
  leadId: string | null
  displayName: string
  lastMessage: string
  lastAt: string
  unreadCount: number
  events: RawEvent[]
  /** Where the conversation is filed: "outside" (they texted first) or the agent who texted first. */
  owner: string
  ownerName: string
}

const OUTSIDE = "outside"
const UNKNOWN_AGENT = "unknown-agent"

interface Group {
  key: string
  name: string
  conversations: Conversation[]
  sent: number
  received: number
  sentToday: number
  unread: number
}

function counterpartyNumber(e: RawEvent): string | null {
  return e.direction === "inbound" ? e.from_number : e.to_number
}

function buildConversations(events: RawEvent[]): Conversation[] {
  const map = new Map<string, RawEvent[]>()
  for (const e of events) {
    const num = e.conv_key ?? counterpartyNumber(e) ?? e.leads?.brokers?.phone ?? null
    if (!num) continue
    const arr = map.get(num) ?? []
    arr.push(e)
    map.set(num, arr)
  }
  return [...map.entries()]
    .map(([number, evs]) => {
      const sorted = evs.slice().sort((a, b) => a.occurred_at.localeCompare(b.occurred_at))
      const last = sorted[sorted.length - 1]
      const withLead = sorted.find((e) => e.leads)
      const broker = withLead?.leads?.brokers
      const displayNumber = number.startsWith("lead:")
        ? (sorted.map(counterpartyNumber).find((n) => !!n && !n.startsWith("lead:")) ?? broker?.phone ?? "")
        : number
      const first = sorted[0]
      return {
        owner: first.direction === "inbound" ? OUTSIDE : (first.agent_id ?? UNKNOWN_AGENT),
        ownerName: first.direction === "inbound" ? "From outside" : (first.agents?.name ?? "Unknown sender"),
        number,
        displayNumber,
        leadId: withLead?.lead_id ?? null,
        displayName: broker?.company_name || broker?.contact_name || displayNumber,
        lastMessage: last.message_body ?? "",
        lastAt: last.occurred_at,
        unreadCount: sorted.filter((e) => e.direction === "inbound" && !e.read_at).length,
        events: sorted,
      }
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt))
}

function timeLabel(iso: string): string {
  const d = new Date(iso)
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  if (sameDay) return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" })
}

function requestNotificationPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) return
  if (Notification.permission === "default") Notification.requestPermission()
}

function notifyNewSms(body: string | null, from: string | null) {
  if (typeof window === "undefined" || !("Notification" in window)) return
  if (Notification.permission !== "granted") return
  try {
    new Notification(`New SMS from ${from ?? "unknown number"}`, { body: body ?? "" })
  } catch {
    // Notification constructor can throw in some contexts (e.g. no service worker); ignore.
  }
}

const SELECT = `
  id, lead_id, direction, message_body, status, occurred_at,
  from_number, to_number, read_at, agent_id,
  agents ( name ),
  leads ( id, brokers ( company_name, contact_name, phone ) )
`

export function MessagesClient({ initialEvents, isAdmin = true }: { initialEvents: RawEvent[]; isAdmin?: boolean }) {
  const [events, setEvents] = useState<RawEvent[]>(initialEvents)
  const [search, setSearch] = useState("")
  const [selectedNumber, setSelectedNumber] = useState<string | null>(null)
  // Admin: file the conversations into "From outside" and one section per agent. Sections open and close.
  const [view, setView] = useState<"sections" | "all">("sections")
  const [openGroups, setOpenGroups] = useState<Set<string>>(new Set([OUTSIDE]))
  const [draft, setDraft] = useState("")
  const [sending, setSending] = useState(false)
  const [addingLead, setAddingLead] = useState(false)
  const bottomRef = useRef<HTMLDivElement>(null)
  const seenIdsRef = useRef<Set<string>>(new Set(initialEvents.map((e) => e.id)))

  const conversations = useMemo(() => buildConversations(events), [events])
  const filtered = conversations.filter((c) => {
    if (!search) return true
    const q = search.toLowerCase()
    return c.displayName.toLowerCase().includes(q) || c.displayNumber.includes(q)
  })
  const selected = conversations.find((c) => c.number === selectedNumber) ?? null

  const sectionsOn = isAdmin && view === "sections"
  const groups: Group[] = (() => {
    if (!sectionsOn) return []
    const todayStr = new Date().toDateString()
    const map = new Map<string, Group>()
    for (const c of filtered) {
      const g = map.get(c.owner) ?? { key: c.owner, name: c.ownerName, conversations: [], sent: 0, received: 0, sentToday: 0, unread: 0 }
      g.conversations.push(c)
      for (const e of c.events) {
        if (e.direction === "outbound") {
          g.sent++
          if (new Date(e.occurred_at).toDateString() === todayStr) g.sentToday++
        } else {
          g.received++
        }
      }
      g.unread += c.unreadCount
      map.set(c.owner, g)
    }
    // "From outside" first, then the busiest agents.
    return [...map.values()].sort((a, b) => (a.key === OUTSIDE ? -1 : b.key === OUTSIDE ? 1 : b.sent - a.sent || a.name.localeCompare(b.name)))
  })()

  function toggleGroup(key: string) {
    setOpenGroups((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  // Searching opens every section so matches are visible; after that each one opens and closes freely.
  useEffect(() => {
    if (search.trim() !== "") setOpenGroups(new Set(conversations.map((c) => c.owner)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search])

  async function refetch() {
    // Agents: masked on the server. The admin reads straight from the database as before.
    const data: unknown[] | null = isAdmin
      ? (
          await createClient()
            .from("outreach_events")
            .select(SELECT)
            .eq("channel", "sms")
            .order("occurred_at", { ascending: true })
        ).data
      : (await fetchAgentSmsInbox()).events
    if (!data) return

    // Notify on anything new we haven't rendered yet, regardless of whether
    // it arrived via the realtime push or the polling fallback below.
    for (const e of data as unknown as RawEvent[]) {
      if (!seenIdsRef.current.has(e.id)) {
        seenIdsRef.current.add(e.id)
        if (e.direction === "inbound") notifyNewSms(e.message_body, e.from_number)
      }
    }
    setEvents(data as unknown as RawEvent[])
  }

  // Realtime push is the fast path; poll as a fallback so the inbox still
  // updates within a few seconds if a push is ever missed or delayed.
  useVisibleInterval(() => refetch(), 8000)

  useEffect(() => {
    requestNotificationPermission()
    const supabase = createClient()
    const channel = supabase
      .channel("messages-inbox")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "outreach_events", filter: "channel=eq.sms" },
        () => refetch(),
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" })
  }, [selected?.events.length])

  function selectConversation(number: string) {
    setSelectedNumber(number)
    const convo = conversations.find((c) => c.number === number)
    if (convo) setOpenGroups((prev) => (prev.has(convo.owner) ? prev : new Set(prev).add(convo.owner)))
    if (convo && convo.unreadCount > 0) {
      setEvents((prev) =>
        prev.map((e) =>
          e.direction === "inbound" && (e.conv_key ?? counterpartyNumber(e)) === number && !e.read_at
            ? { ...e, read_at: new Date().toISOString() }
            : e,
        ),
      )
      markConversationRead(number)
    }
  }

  async function handleSend() {
    if (!selected || !draft.trim() || sending) return
    const text = draft.trim()
    setDraft("")
    setSending(true)

    const optimistic: RawEvent = {
      id: `optimistic-${Date.now()}`,
      lead_id: selected.leadId,
      direction: "outbound",
      message_body: text,
      status: "sending",
      occurred_at: new Date().toISOString(),
      from_number: null,
      to_number: selected.number,
      read_at: null,
      leads: null,
    }
    setEvents((prev) => [...prev, optimistic])

    const { error } = await sendInboxSms(selected.number, text, selected.leadId)
    if (error) {
      toast.error(`Failed to send: ${error}`)
      setEvents((prev) => prev.filter((e) => e.id !== optimistic.id))
      setDraft(text)
    } else {
      refetch()
    }
    setSending(false)
  }

  async function handleAddAsLead() {
    if (!selected) return
    setAddingLead(true)
    const { error } = await addNumberAsLead(selected.number)
    if (error) toast.error(`Failed to add lead: ${error}`)
    else {
      toast.success("Lead created")
      await refetch()
    }
    setAddingLead(false)
  }

  function renderRow(c: Conversation) {
    const isActive = c.number === selectedNumber
    const unread = c.unreadCount > 0
    return (
       <button
         key={c.number}
         onClick={() => selectConversation(c.number)}
         className={`w-full flex items-start gap-2.5 px-3 py-3 border-b text-left transition-colors duration-150 ease-[var(--ease-out)] hover:bg-muted/40 ${
           isActive ? "bg-accent" : ""
         }`}
       >
         <div className="size-9 rounded-full bg-muted flex items-center justify-center shrink-0 text-sm font-medium">
           {c.displayName.trim()[0]?.toUpperCase() ?? "#"}
         </div>
         <div className="min-w-0 flex-1">
           <div className="flex items-center justify-between gap-2">
             <p className={`text-sm truncate ${unread ? "font-semibold" : "font-medium"}`}>
               {c.displayName}
             </p>
             {!c.leadId && <span className="shrink-0 rounded-full border px-1.5 text-[9px] text-muted-foreground">Not in leads</span>}
             <span className="text-[11px] text-muted-foreground shrink-0">{timeLabel(c.lastAt)}</span>
           </div>
           <div className="flex items-center justify-between gap-2 mt-0.5">
             <p className={`text-xs truncate ${unread ? "text-foreground font-medium" : "text-muted-foreground"}`}>
               {c.lastMessage || "—"}
             </p>
             {unread && (
               <span className="shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold flex items-center justify-center">
                 {c.unreadCount}
               </span>
             )}
           </div>
         </div>
       </button>
    )
  }

  return (
    <div className="flex h-full border-t">
      {/* Left panel — conversation list */}
      <div className={`w-full shrink-0 flex-col border-r md:flex md:w-80 ${selected ? "hidden" : "flex"}`}>
        <div className="p-3 border-b">
          <div className="relative">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 size-3.5 text-muted-foreground" />
            <Input
              placeholder="Search name or number…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="pl-8 h-8 text-sm"
            />
          </div>
          {isAdmin && (
            <Button
              variant="outline"
              size="sm"
              className="mt-2 h-7 text-xs px-2.5"
              onClick={() => setView(view === "sections" ? "all" : "sections")}
              title={view === "sections" ? "Show one flat list" : "Group by outside texts and by agent"}
            >
              {view === "sections" ? "Flat list" : "Sections"}
            </Button>
          )}
        </div>
        <div className="flex-1 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="py-14 flex flex-col items-center gap-2.5 text-center px-4">
              <MessageSquare className="size-8 text-muted-foreground/40" />
              <p className="text-sm text-muted-foreground">
                {conversations.length === 0 ? "No SMS conversations yet." : "No matches."}
              </p>
            </div>
          ) : (
            sectionsOn ? (
              groups.map((g) => {
                const open = openGroups.has(g.key)
                const outside = g.key === OUTSIDE
                return (
                  <div key={g.key} className="border-b">
                    <button
                      type="button"
                      onClick={() => toggleGroup(g.key)}
                      aria-expanded={open}
                      className="flex w-full items-center gap-2 bg-muted/30 px-3 py-2.5 text-left hover:bg-muted/50"
                    >
                      <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform duration-200 ${open ? "" : "-rotate-90"}`} />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold">{g.name}</p>
                        <p className="text-[11px] text-muted-foreground">
                          {outside
                            ? `${g.received} received · ${g.conversations.length} conversation${g.conversations.length === 1 ? "" : "s"}`
                            : `${g.sent} sent${g.sentToday ? ` (${g.sentToday} today)` : ""} · ${g.received} repl${g.received === 1 ? "y" : "ies"} · ${g.conversations.length} conversation${g.conversations.length === 1 ? "" : "s"}`}
                        </p>
                      </div>
                      {g.unread > 0 && (
                        <span className="shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-red-600 text-white text-[10px] font-semibold flex items-center justify-center">
                          {g.unread}
                        </span>
                      )}
                    </button>
                    {open && g.conversations.map(renderRow)}
                  </div>
                )
              })
            ) : (
              filtered.map(renderRow)
            )
          )}
        </div>
      </div>

      {/* Right panel — chat window */}
      <div className={`min-w-0 flex-1 flex-col md:flex ${selected ? "flex" : "hidden"}`}>
        {!selected ? (
          <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-4">
            <MessageSquare className="size-10 text-muted-foreground/30" />
            <p className="text-sm text-muted-foreground">Select a conversation to view messages.</p>
          </div>
        ) : (
          <>
            {/* Header */}
            <div className="flex items-center justify-between gap-3 px-3 sm:px-4 py-3 border-b shrink-0">
              <button
                type="button"
                onClick={() => setSelectedNumber(null)}
                aria-label="Back to conversations"
                className="-ml-1 flex size-9 shrink-0 items-center justify-center rounded-md hover:bg-muted md:hidden"
              >
                <ArrowLeft className="size-4" />
              </button>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <p className="font-medium text-sm truncate">{selected.displayName}</p>
                  {selected.leadId ? (
                    <HoverPrefetchLink href={`/leads/${selected.leadId}`} className="inline-flex">
                      <Badge className="text-[10px] bg-emerald-100 text-emerald-800 hover:bg-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300">
                        In leads
                      </Badge>
                    </HoverPrefetchLink>
                  ) : (
                    <Badge variant="outline" className="text-[10px]">Not in leads</Badge>
                  )}
                </div>
                <p className="text-xs text-muted-foreground font-mono">{selected.displayNumber}</p>
              </div>
              {!selected.leadId && (
                <Button size="sm" variant="outline" className="gap-1.5 shrink-0" onClick={handleAddAsLead} disabled={addingLead}>
                  <UserPlus className="size-3.5" />
                  {addingLead ? "Adding…" : "Add as Lead"}
                </Button>
              )}
            </div>

            {/* Messages */}
            <div className="flex-1 overflow-y-auto px-4 py-4 space-y-2 bg-muted/20">
              {selected.events.map((ev) => {
                const isOutbound = ev.direction === "outbound"
                return (
                  <div key={ev.id} className={`flex ${isOutbound ? "justify-end" : "justify-start"}`}>
                    <div className={`max-w-[70%] flex flex-col gap-0.5 ${isOutbound ? "items-end" : "items-start"}`}>
                      <div
                        className={`rounded-2xl px-3 py-2 text-sm whitespace-pre-wrap break-words ${
                          isOutbound
                            ? "bg-blue-600 text-white rounded-br-sm"
                            : "bg-muted text-foreground rounded-bl-sm"
                        }`}
                      >
                        {ev.message_body}
                      </div>
                      <span className="text-[11px] text-muted-foreground px-1">
                        {timeLabel(ev.occurred_at)}
                      </span>
                    </div>
                  </div>
                )
              })}
              <div ref={bottomRef} />
            </div>

            {/* Composer */}
            <div className="border-t p-3 shrink-0 space-y-1.5">
              <div className="flex gap-2 items-end">
                <textarea
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault()
                      handleSend()
                    }
                  }}
                  placeholder="Type a reply… (Enter to send)"
                  rows={2}
                  disabled={sending}
                  className="flex-1 resize-none rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-ring placeholder:text-muted-foreground disabled:opacity-50"
                />
                <Button size="sm" className="gap-1.5 shrink-0" onClick={handleSend} disabled={!draft.trim() || sending}>
                  <Send className="size-3.5" />
                  Send
                </Button>
              </div>
              <p className={`text-[11px] text-right ${draft.length > CHAR_LIMIT ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground"}`}>
                {draft.length}/{CHAR_LIMIT}
              </p>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
