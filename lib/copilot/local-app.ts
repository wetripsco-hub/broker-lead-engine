// Is this the admin's own computer? On its own, so that middleware.ts can use it too.
export function isLocalHost(host: string | null): boolean {
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/i.test(host ?? "")
}

/** The app running on the admin's own computer, opened there. Never true on the website. */
export function isLocalApp(headers: Headers): boolean {
  if (process.env.COPILOT_CLAUDE_LOCAL !== "1" || process.env.VERCEL) return false
  if (!isLocalHost(headers.get("host"))) return false
  // Set by a proxy or tunnel in front of the app; Next's own server sets it to the same host.
  const forwarded = headers.get("x-forwarded-host")
  return forwarded === null || isLocalHost(forwarded)
}
