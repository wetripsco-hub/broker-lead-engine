import type { Metadata } from "next"
import { currentAgreement } from "@/lib/agreement"
import { AgreementText } from "@/components/agreement/agreement-text"
import { SignForm } from "./sign-form"
import { DeclineForm } from "./decline-form"
import { INVITE_TOKEN_RE } from "@/lib/agreement/recruit"

export const metadata: Metadata = {
  title: "Sales Agent Agreement · Loadlinkers",
  description: "Loadlinkers sales agent code of conduct and commission agreement.",
  robots: { index: false, follow: false },
}

export default async function AgreementPage({ searchParams }: { searchParams: Promise<{ invite?: string | string[] }> }) {
  const doc = currentAgreement()
  // A personal link from the Recruiter thread. Anything else is the plain public page.
  const raw = (await searchParams).invite
  const invite = typeof raw === "string" && INVITE_TOKEN_RE.test(raw) ? raw : null
  return (
    <main className="min-h-screen bg-background">
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-8 sm:py-12">
        <p className="text-xs font-bold tracking-[0.2em] text-foreground">{doc.brand}</p>
        <AgreementText doc={doc} />
        <SignForm doc={doc} invite={invite} />
        {invite && <DeclineForm invite={invite} />}
        <footer className="text-sm text-muted-foreground">{doc.footer}</footer>
      </div>
    </main>
  )
}
