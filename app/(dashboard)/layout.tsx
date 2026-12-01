import { redirect } from "next/navigation"
import { createClient } from "@/lib/supabase/server"
import { SidebarProvider, SidebarTrigger } from "@/components/ui/sidebar"
import { AppSidebar } from "@/components/layout/app-sidebar"
import { PageTransition } from "@/components/layout/page-transition"
import { Toaster } from "@/components/ui/sonner"
import { PresenceHeartbeat } from "@/components/layout/presence-heartbeat"
import { EarningsChip } from "@/components/layout/earnings-chip"
import { TelnyxBalanceChip } from "@/components/layout/telnyx-balance-chip"
import { AgentNotices } from "@/components/notices/agent-notices"
import { Suspense } from "react"
import { newAgreementsCount } from "@/lib/agreement/admin"
import type { UserRole } from "@/types/database"

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) redirect("/login")

  const role = (user.app_metadata?.role as UserRole) ?? "agent"

  // The look-ups are independent, so they are asked together.
  const [
    { data: agentData },
    { count: unreadSmsCount },
    { count: unreadEmailCount },
    { count: pendingRequestsCount },
    { count: ticketsBadgeCount },
    { count: supportRequestsCount },
    { count: callbacksCount },
  ] = await Promise.all([
    supabase.from("agents").select("id, name, active").eq("user_id", user.id).maybeSingle(),
    supabase
      .from("outreach_events")
      .select("id", { count: "exact", head: true })
      .eq("channel", "sms")
      .eq("direction", "inbound")
      .is("read_at", null),
    supabase
      .from("outreach_events")
      .select("id", { count: "exact", head: true })
      .eq("channel", "email")
      .eq("direction", "inbound")
      .is("read_at", null),
    // Admin only: after-hours requests waiting for a decision (sidebar badge).
    role === "admin"
      ? (supabase.from("after_hours_requests") as any).select("id", { count: "exact", head: true }).eq("status", "pending")
      : Promise.resolve({ count: 0 }),
    // Support badge. Admin: tickets waiting for an answer; agent (RLS: own only): unopened answers.
    role === "admin"
      ? (supabase.from("support_tickets") as any).select("id", { count: "exact", head: true }).eq("status", "open")
      : (supabase.from("support_tickets") as any).select("id", { count: "exact", head: true }).eq("agent_unread", true),
    // Admin only: open login-screen "Contact Support" requests.
    role === "admin"
      ? (supabase.from("support_requests") as any).select("id", { count: "exact", head: true }).eq("status", "open")
      : Promise.resolve({ count: 0 }),
    // Admin only: missed callbacks / voicemails not handled yet.
    role === "admin"
      ? (supabase.from("callbacks") as any)
          .select("id", { count: "exact", head: true })
          .is("handled_at", null)
          .in("status", ["missed", "voicemail"])
      : Promise.resolve({ count: 0 }),
  ])

  // Admin only: agent agreements signed since the admin last opened the Agreements tab.
  const agreementsCount = role === "admin" ? await newAgreementsCount(user.id) : 0

  const agent = agentData as { id: string; name: string; active?: boolean } | null
  // Disabled while still signed in: sign out and show "Technical issue. Please contact your admin."
  if (role !== "admin" && agent?.active === false) redirect("/auth/disabled")
  const userName = agent?.name ?? user.email ?? "User"

  return (
    <SidebarProvider>
      <AppSidebar
        userName={userName}
        userEmail={user.email ?? ""}
        role={role}
        agentId={agent?.id ?? null}
        unreadSmsCount={unreadSmsCount ?? 0}
        unreadEmailCount={unreadEmailCount ?? 0}
        pendingRequestsCount={(pendingRequestsCount as number | null) ?? 0}
        ticketsBadgeCount={(ticketsBadgeCount as number | null) ?? 0}
        supportRequestsCount={(supportRequestsCount as number | null) ?? 0}
        agreementsCount={agreementsCount}
        callbacksCount={(callbacksCount as number | null) ?? 0}
      />
      <main className="flex min-w-0 flex-1 flex-col min-h-screen overflow-x-hidden">
        {/* Agents: the admin's notices (ticker across the top, popups). */}
        {role !== "admin" && agent && (
          <Suspense fallback={null}>
            <AgentNotices agentId={agent.id} />
          </Suspense>
        )}
        <header className="flex items-center h-12 px-4 border-b shrink-0">
          <SidebarTrigger className="-ml-2 size-10 md:-ml-1 md:size-7" />
          {/* Agents: level + balance on every page (admins have no earnings). */}
          {role !== "admin" && agent && (
            <Suspense fallback={null}>
              <EarningsChip agentId={agent.id} />
            </Suspense>
          )}
          {/* Admin: Telnyx calling/SMS credit left. */}
          {role === "admin" && (
            <Suspense fallback={null}>
              <TelnyxBalanceChip />
            </Suspense>
          )}
        </header>
        <div className="flex-1 overflow-y-auto">
          <PageTransition>{children}</PageTransition>
        </div>
      </main>
      <Toaster richColors position="top-right" />
      <PresenceHeartbeat />
    </SidebarProvider>
  )
}
