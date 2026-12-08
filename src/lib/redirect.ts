/**
 * Safe post-login redirects.
 *
 * `?next=` arrives from a URL, so it is attacker-controlled. Only a same-origin
 * absolute path is accepted: `//evil.example` and `/\evil.example` are
 * protocol-relative URLs, and browsers take both of them off-site.
 */

/** The path to redirect to after signing in. */
export function safeRedirectPath(value: string | null | undefined): string {
  const fallback = '/admin/submissions'
  if (typeof value !== 'string' || value === '') return fallback
  if (!value.startsWith('/')) return fallback
  if (value.startsWith('//') || value.includes('\\')) return fallback
  // A control character or newline in a header value is not worth reasoning about.
  if (/[\u0000-\u001f]/.test(value)) return fallback
  return value
}
