/**
 * Live check against the real Huaqiu token endpoint.
 *
 * Skipped unless `HUAQIU_LIVE=1`, because it needs the public internet and the
 * automated suite must stay offline (see `vitest.config.ts`).
 *
 * ```bash
 * HUAQIU_LIVE=1 npx vitest run tests/live
 * ```
 *
 * What it proves, and nothing more: the answer envelope the provider parses is
 * the one the platform actually sends today. A valid credential is not used
 * here — a live token is a secret, and the suite must not need one.
 */
import { describe, expect, it } from 'vitest'
import { createValidateIdentityProvider } from '@/modules/identity/providers/validate'

const live = process.env.HUAQIU_LIVE === '1'

describe.skipIf(!live)('Huaqiu token check (live)', () => {
  it('refuses a credential the platform rejects, without touching the network shape', async () => {
    const provider = createValidateIdentityProvider({ timeoutMs: 10_000 })
    const request = new Request('https://marketplace.test/api/v1/submissions', {
      headers: { 'x-user-token': '__not_a_real_token__', 'x-huaqiu-user': 'probe' },
    })
    // 401 with a message about the credential — not the generic
    // "authentication is required" that a deployment with no identity
    // provider used to answer, which read like the token was never sent.
    await expect(provider.resolve(request)).rejects.toMatchObject({
      code: 'unauthorized',
      status: 401,
      message: 'the supplied Huaqiu token is not valid',
    })
  })
})
