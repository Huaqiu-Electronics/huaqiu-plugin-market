/**
 * The identity provider that the platform's token check backs.
 *
 * These tests exist because the previous provider selection could authenticate
 * nobody and still answer 401 "authentication is required" — a response that is
 * indistinguishable from a rejected credential. Everything below pins the
 * distinction between "no credential", "bad credential" and "a good credential
 * whose holder did not say who they are".
 */
import { describe, expect, it, vi } from 'vitest'
import { AppError } from '@/lib/errors'
import { loadConfig } from '@/lib/config'
import { createIdentityProvider } from '@/modules/identity'
import {
  DEFAULT_VALIDATE_URL,
  HUAQIU_USER_HEADER,
  createValidateIdentityProvider,
} from '@/modules/identity/providers/validate'
import { testConfig } from './support/harness'

const VALIDATE_URL = 'https://www.eda.cn/api/token/validate'

/** A fetch double that records what it was asked and answers like the platform. */
function fakeFetch(answer: { status?: number; body?: unknown; raw?: string }) {
  const calls: { url: string; method: string; accept: string | null }[] = []
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const headers = new Headers(init?.headers)
    calls.push({ url, method: init?.method ?? 'GET', accept: headers.get('accept') })
    const status = answer.status ?? 200
    const text = answer.raw ?? JSON.stringify(answer.body ?? {})
    return new Response(text, { status, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
  return { impl, calls }
}

const provider = (answer: Parameters<typeof fakeFetch>[0]) => {
  const fetch = fakeFetch(answer)
  return {
    calls: fetch.calls,
    instance: createValidateIdentityProvider({ url: VALIDATE_URL, timeoutMs: 1_000, fetchImpl: fetch.impl }),
  }
}

const request = (headers: Record<string, string> = {}): Request =>
  new Request('https://marketplace.test/api/v1/submissions', { method: 'POST', headers })

describe('validate identity provider', () => {
  it('accepts a live token and names the caller from the attested header', async () => {
    const { instance, calls } = provider({ body: { code: 200000, message: 'success', result: true } })
    const actor = await instance.resolve(request({ 'x-user-token': 'tok', [HUAQIU_USER_HEADER]: 'user-42' }))
    expect(actor).toMatchObject({ externalId: 'user-42', displayName: 'user-42', roles: ['contributor'] })
    // The token rides in the query string: that is the platform's contract, and
    // the reason configuration refuses a plaintext endpoint in production.
    expect(calls[0]?.method).toBe('GET')
    expect(calls[0]?.url).toBe(`${VALIDATE_URL}?token=tok`)
    expect(calls[0]?.accept).toBe('application/json')
  })

  it('reports a rejected credential, not a missing one', async () => {
    const { instance } = provider({ body: { code: 200000, message: 'success', result: false } })
    await expect(instance.resolve(request({ 'x-user-token': 'stale', [HUAQIU_USER_HEADER]: 'u1' }))).rejects.toMatchObject({
      code: 'unauthorized',
      message: 'the supplied Huaqiu token is not valid',
      status: 401,
    })
  })

  it('refuses a genuine token whose holder did not identify itself', async () => {
    const { instance } = provider({ body: { code: 200000, message: 'success', result: true } })
    // 400, not 401: the user is signed in, the client broke the contract. A 401
    // here would send the panel down "sign in again" for a client bug.
    await expect(instance.resolve(request({ 'x-user-token': 'tok' }))).rejects.toMatchObject({
      code: 'invalid_input',
      status: 400,
    })
    await expect(instance.resolve(request({ 'x-user-token': 'tok' }))).rejects.toThrow(/x-huaqiu-user/)
  })

  it('recovers a percent-encoded display name', async () => {
    const { instance } = provider({ body: { result: true } })
    const actor = await instance.resolve(
      request({ 'x-user-token': 'tok', [HUAQIU_USER_HEADER]: 'u1', 'x-huaqiu-nickname': encodeURIComponent('张工') }),
    )
    expect(actor?.displayName).toBe('张工')
  })

  it('treats a request with no credential as anonymous', async () => {
    const { instance, calls } = provider({ body: { result: true } })
    expect(await instance.resolve(request())).toBeNull()
    expect(calls).toEqual([])
  })

  it('reads the token from the SSO cookie when a page cannot set headers', async () => {
    const { instance } = provider({ body: { result: true } })
    const actor = await instance.resolve(
      new Request('https://marketplace.test/', {
        headers: { cookie: 'a=1; huaqiu_token=cookie-token; huaqiu_user=cookie-user' },
      }),
    )
    expect(actor?.externalId).toBe('cookie-user')
  })

  it('uses the identity the platform resolved when the answer carries one', async () => {
    const { instance } = provider({ body: { code: 200000, result: { userId: 77, nickname: 'Ada' } } })
    // The attested header is ignored: a derived identity always beats a claim.
    const actor = await instance.resolve(request({ 'x-user-token': 'tok', [HUAQIU_USER_HEADER]: 'impostor' }))
    expect(actor).toMatchObject({ externalId: '77', displayName: 'Ada' })
  })

  it('reports an unavailable check as retryable, never as a bad token', async () => {
    const { instance } = provider({ status: 502, body: { message: 'bad gateway' } })
    await expect(instance.resolve(request({ 'x-user-token': 'tok' }))).rejects.toMatchObject({
      code: 'unauthorized',
      status: 503,
    })
  })

  it('refuses a 200 that is not the platform envelope', async () => {
    const { instance } = provider({ raw: '<html>maintenance</html>' })
    await expect(instance.resolve(request({ 'x-user-token': 'tok' }))).rejects.toMatchObject({ status: 502 })
  })

  it('refuses an envelope with an error code', async () => {
    const { instance } = provider({ body: { code: 500000, message: '系统开小差啦', result: true } })
    await expect(instance.resolve(request({ 'x-user-token': 'tok' }))).rejects.toBeInstanceOf(AppError)
    await expect(instance.resolve(request({ 'x-user-token': 'tok' }))).rejects.toMatchObject({ status: 502 })
  })
})

describe('identity provider selection', () => {
  // The chain names each provider it composes ("a+b+c"). These tests are about
  // which authenticator answers first, so they read the head of that chain; the
  // POC portal account and the dev header always tag along behind it.
  const head = (name: string): string => name.split('+')[0] ?? name

  it('defaults to the platform token check', () => {
    const config = loadConfig({ NODE_ENV: 'development' } as NodeJS.ProcessEnv)
    const chosen = createIdentityProvider(config)
    expect(head(chosen.name)).toBe('huaqiu-validate')
    expect(chosen.enabled).toBe(true)
    expect(config.huaqiuValidation.url).toBe(DEFAULT_VALIDATE_URL)
  })

  it('prefers an endpoint that resolves the user itself', () => {
    const config = testConfig({ ALLOW_DEV_IDENTITY: '0', HUAQIU_IDENTITY_URL: 'https://auth.example/verify' })
    expect(head(createIdentityProvider(config).name)).toBe('huaqiu')
  })

  it('lets an explicitly enabled dev identity answer a request that carries no Huaqiu token', () => {
    const config = testConfig({ ALLOW_DEV_IDENTITY: '1' })
    expect(createIdentityProvider(config).name).toContain('dev')
  })

  it('never lets the dev header shadow an endpoint that resolves a real identity', () => {
    const config = testConfig({ ALLOW_DEV_IDENTITY: '1', HUAQIU_IDENTITY_URL: 'https://auth.example/verify' })
    expect(head(createIdentityProvider(config).name)).toBe('huaqiu')
  })

  it('never lets the dev header discard a real token', async () => {
    // The regression this pins: `ALLOW_DEV_IDENTITY=1` used to replace the token
    // check, so a signed-in DSH Host that sent `x-user-token` was told to sign in
    // — with no dev header to fall back on. The token check now answers first and
    // the dev header is only a fallback, so both credentials work in one process.
    const fetch = fakeFetch({ body: { code: 200000, result: true } })
    vi.stubGlobal('fetch', fetch.impl)
    try {
      const config = testConfig({ ALLOW_DEV_IDENTITY: '1' })
      const provider = createIdentityProvider(config)

      const viaToken = await provider.resolve(
        request({ 'x-user-token': 'tok', [HUAQIU_USER_HEADER]: 'user-42' }),
      )
      expect(viaToken).toMatchObject({ externalId: 'user-42' })

      // No token: the dev header answers, and no network call is made for it.
      const callsBefore = fetch.calls.length
      const viaDev = await provider.resolve(request({ 'x-dev-user': 'alice' }))
      expect(viaDev).toMatchObject({ externalId: 'alice' })
      expect(fetch.calls.length).toBe(callsBefore)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('treats an empty variable as unset, so a bare compose file boots', () => {
    // Compose and k8s pass a declared-but-unset variable as "". Refusing it
    // would crash a container nobody misconfigured.
    const config = loadConfig({ NODE_ENV: 'production', HUAQIU_IDENTITY_URL: '', HUAQIU_VALIDATE_URL: '' } as NodeJS.ProcessEnv)
    expect(config.huaqiuIdentity).toBeUndefined()
    expect(config.huaqiuValidation.url).toBe(DEFAULT_VALIDATE_URL)
    expect(head(createIdentityProvider(config).name)).toBe('huaqiu-validate')
  })

  it('refuses a plaintext token check in production', () => {
    // The token is a query parameter, so it would land in proxy logs.
    expect(() =>
      loadConfig({ NODE_ENV: 'production', HUAQIU_VALIDATE_URL: 'http://www.eda.cn/api/token/validate' } as NodeJS.ProcessEnv),
    ).toThrow(/https/)
  })
})
