/** Same-site path to continue to after sign-in (e.g. /checkout); anything else falls back to /account. */
export function safeNextPath(raw: string | null | undefined): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return '/account';
  return raw;
}
