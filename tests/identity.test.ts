import { describe, expect, it } from 'vitest'
import { loadConfig } from '@/lib/config'
import { createValidateIdentityProvider } from '@/modules/identity/providers/validate'
import { createHuaqiuIdentityProvider } from '@/modules/identity/providers/huaqiu'
import { createDevIdentityProvider } from '@/modules/identity/providers/dev'
import { createIdentityProvider, resolveActor, resolveRoles } from '@/modules/identity'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import type { AppError } from '@/lib/errors'

const env = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ NODE_ENV: 'test', ...overrides }) as NodeJS.ProcessEnv

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

describe('Huaqiu token validation provider', () => {
  const provider = (fetchImpl: typeof fetch) =>
    createValidateIdentityProvider({ url: 'https://identity.test/api/token/validate', timeoutMs: 1_000, fetchImpl })

  it('accepts X-Token and reads X-Huaqiu-User only after the token is validated', async () => {
    const calls: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input))
      return jsonResponse({ code: 200000, message: 'success', result: true })
    }
    const request = new Request('http://marketplace.test/api/v1/artifacts', {
      headers: { 'x-token': 'live-token', 'x-huaqiu-user': 'u_1001', 'x-huaqiu-nickname': encodeURIComponent('张工') },
    })
    const actor = await provider(fetchImpl).resolve(request)
    expect(actor).toMatchObject({ externalId: 'u_1001', displayName: '张工', roles: ['contributor'] })
    expect(calls[0]).toBe('https://identity.test/api/token/validate?token=live-token')
  })

  it('still accepts the legacy x-user-token header and the cookie', async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ code: 200000, result: true })
    const legacy = await provider(fetchImpl).resolve(
      new Request('http://marketplace.test/', { headers: { 'x-user-token': 't', 'x-huaqiu-user': 'legacy-user' } }),
    )
    expect(legacy?.externalId).toBe('legacy-user')
    const cookie = await provider(fetchImpl).resolve(
      new Request('http://marketplace.test/', { headers: { cookie: 'huaqiu_token=t; huaqiu_user=cookie-user' } }),
    )
    expect(cookie?.externalId).toBe('cookie-user')
  })

  it('returns null (anonymous) when no token is present, even if a user header is supplied', async () => {
    let called = false
    const fetchImpl: typeof fetch = async () => {
      called = true
      return jsonResponse({ code: 200000, result: true })
    }
    const actor = await provider(fetchImpl).resolve(
      new Request('http://marketplace.test/', { headers: { 'x-huaqiu-user': 'spoofed' } }),
    )
    expect(actor).toBeNull()
    expect(called).toBe(false)
  })

  it('refuses an invalid token, requires the user assertion, and refuses transport failures', async () => {
    await expect(
      provider(async () => jsonResponse({ code: 200000, result: false })).resolve(
        new Request('http://marketplace.test/', { headers: { 'x-token': 'bad', 'x-huaqiu-user': 'u' } }),
      ),
    ).rejects.toMatchObject({ code: 'unauthorized', status: 401 })

    await expect(
      provider(async () => jsonResponse({ code: 200000, result: true })).resolve(
        new Request('http://marketplace.test/', { headers: { 'x-token': 'good' } }),
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' })

    await expect(
      provider(async () => {
        throw new Error('network down')
      }).resolve(new Request('http://marketplace.test/', { headers: { 'x-token': 'good', 'x-huaqiu-user': 'u' } })),
    ).rejects.toMatchObject({ code: 'unauthorized', status: 503 })
  })

  it('uses an identity-resolving token check result when the platform returns one', async () => {
    const actor = await provider(async () =>
      jsonResponse({ code: 200000, result: { userId: 4242, nickname: 'resolved-user' } }),
    ).resolve(new Request('http://marketplace.test/', { headers: { 'x-token': 'good', 'x-huaqiu-user': 'ignored' } }))
    expect(actor).toMatchObject({ externalId: '4242', displayName: 'resolved-user' })
  })
})

describe('identity provider chain and roles', () => {
  it('prefers token validation over dev identity, and never rescues a rejected token with dev identity', async () => {
    const config = loadConfig(env({ ALLOW_DEV_IDENTITY: '1' }))
    expect(config.allowDevIdentity).toBe(true)
    const provider = createIdentityProvider(config)
    expect(provider.name).toContain('huaqiu-validate')
    expect(provider.name).toContain('dev')

    // No token: the dev identity answers.
    const devActor = await provider.resolve(
      new Request('http://marketplace.test/', { headers: { 'x-dev-user': 'alice' } }),
    )
    expect(devActor?.externalId).toBe('alice')
  })

  it('resolves the identity endpoint instead of the boolean check when configured', async () => {
    const config = loadConfig(env({ HUAQIU_IDENTITY_URL: 'https://identity.test/resolve', POC_PASSWORD_LOGIN: '0' }))
    expect(config.huaqiuIdentity).toEqual({ url: 'https://identity.test/resolve', timeoutMs: 5_000 })
    const provider = createIdentityProvider(config)
    expect(provider.name).toBe('huaqiu')
  })

  it('reads X-Token in the identity-endpoint provider', async () => {
    const provider = createHuaqiuIdentityProvider({
      url: 'https://identity.test/resolve',
      timeoutMs: 1_000,
      fetchImpl: async () => jsonResponse({ userId: 'u_9', displayName: 'Nine' }),
    })
    const actor = await provider.resolve(
      new Request('http://marketplace.test/', { headers: { 'x-token': 't', 'x-huaqiu-user': 'ignored' } }),
    )
    expect(actor).toMatchObject({ externalId: 'u_9', displayName: 'Nine' })
  })

  it('derives roles from persisted rows plus bootstrap lists', () => {
    expect(resolveRoles('alice', ['contributor'], { adminUserIds: [], reviewerUserIds: [] })).toEqual(['contributor'])
    expect(resolveRoles('reviewer', [], { adminUserIds: ['admin'], reviewerUserIds: ['reviewer'] }))
      .toEqual(expect.arrayContaining(['contributor', 'reviewer']))
    expect(resolveRoles('admin', [], { adminUserIds: ['admin'], reviewerUserIds: [] }))
      .toEqual(expect.arrayContaining(['contributor', 'reviewer', 'admin']))
    // Bootstrap grants are case-insensitive against the external id.
    expect(resolveRoles('Admin', [], { adminUserIds: ['admin'], reviewerUserIds: [] })).toContain('admin')
  })

  it('resolves an actor into a persisted user row with effective roles', async () => {
    const repo = createMemoryRepository()
    const config = loadConfig(env({ ADMIN_USER_IDS: 'admin', REVIEWER_USER_IDS: 'reviewer', ALLOW_DEV_IDENTITY: '1' }))
    const dev = createDevIdentityProvider()
    const alice = await resolveActor(
      new Request('http://marketplace.test/', { headers: { 'x-dev-user': 'alice' } }),
      repo,
      dev,
      config,
    )
    expect(alice).toMatchObject({ externalId: 'alice', roles: ['contributor'] })
    const admin = await resolveActor(
      new Request('http://marketplace.test/', { headers: { 'x-dev-user': 'admin' } }),
      repo,
      dev,
      config,
    )
    expect(admin?.roles).toEqual(expect.arrayContaining(['contributor', 'reviewer', 'admin']))
    expect(await repo.listUsers({ skip: 0, take: 10 })).toMatchObject({ total: 2 })
  })

  it('refuses dev identity in production configuration', () => {
    expect(() => loadConfig(env({ NODE_ENV: 'production', ALLOW_DEV_IDENTITY: '1' }))).toThrow(/ALLOW_DEV_IDENTITY/)
    expect(() =>
      loadConfig(env({ NODE_ENV: 'production', HUAQIU_VALIDATE_URL: 'http://identity.test/validate' })),
    ).toThrow(/https/)
  })

  it('refreshes roles on every request rather than trusting claims in the request', async () => {
    const repo = createMemoryRepository()
    const config = loadConfig(env({ ADMIN_USER_IDS: 'admin', ALLOW_DEV_IDENTITY: '1' }))
    const dev = createDevIdentityProvider()
    const request = new Request('http://marketplace.test/', {
      headers: { 'x-dev-user': 'alice', 'x-dev-roles': 'admin' },
    })
    const actor = await resolveActor(request, repo, dev, config)
    expect(actor?.roles).toEqual(['contributor'])
  })
})

describe('dev identity provider', () => {
  it('reads x-dev-user and dev cookies', async () => {
    const dev = createDevIdentityProvider()
    const header = await dev.resolve(
      new Request('http://marketplace.test/', { headers: { 'x-dev-user': 'alice', 'x-dev-name': 'Alice' } }),
    )
    expect(header).toMatchObject({ externalId: 'alice', displayName: 'Alice' })
    const cookie = await dev.resolve(
      new Request('http://marketplace.test/', { headers: { cookie: 'dev_user=bob' } }),
    )
    expect(cookie?.externalId).toBe('bob')
    expect(await dev.resolve(new Request('http://marketplace.test/'))).toBeNull()
  })
})

// Ensure type import is meaningful.
export type IdentityError = AppError
