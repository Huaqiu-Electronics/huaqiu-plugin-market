/**
 * The POC portal account.
 *
 * A single configured username and password, exchanged for a signed cookie, so
 * a proof-of-concept demo can open `/admin/submissions` without a Huaqiu
 * session. These tests pin the parts that would otherwise be discovered the
 * hard way: that switching it off really removes it, that a session cannot be
 * forged or outlive a password change, and that it never rescues a rejected
 * Huaqiu token.
 */
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_POC_PASSWORD, DEFAULT_POC_USERNAME, loadConfig } from '@/lib/config'
import { createIdentityProvider, resolveActor, resolveRoles } from '@/modules/identity'
import {
  POC_SESSION_COOKIE,
  POC_SESSION_TTL_SECONDS,
  createPasswordIdentityProvider,
  createSessionToken,
  credentialsMatch,
  readSessionToken,
} from '@/modules/identity/providers/password'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { safeRedirectPath } from '@/lib/redirect'

const env = (overrides: Record<string, string> = {}): NodeJS.ProcessEnv =>
  ({ NODE_ENV: 'test', ...overrides }) as NodeJS.ProcessEnv

const account = (overrides: Partial<{ username: string; password: string; ttlSeconds: number; now: () => number }> = {}) => ({
  username: DEFAULT_POC_USERNAME,
  password: DEFAULT_POC_PASSWORD,
  ...overrides,
})

const withCookie = (value: string, headers: Record<string, string> = {}): Request =>
  new Request('https://marketplace.test/admin/submissions', {
    headers: { ...headers, cookie: `${POC_SESSION_COOKIE}=${encodeURIComponent(value)}` },
  })

describe('POC account configuration', () => {
  it('ships an admin account and grants it the admin role through the ordinary bootstrap path', () => {
    const config = loadConfig(env())
    expect(config.passwordLogin).toEqual({ username: 'admin', password: 'huaqiu' })
    // Not a special case downstream: the account's id is in the same grant list
    // every other administrator uses, so revoking it is one setting.
    expect(config.adminUserIds).toContain('admin')
    expect(resolveRoles('admin', [], { adminUserIds: config.adminUserIds, reviewerUserIds: [] }))
      .toEqual(expect.arrayContaining(['contributor', 'reviewer', 'admin']))
  })

  it('grants nothing when the account is switched off', () => {
    const config = loadConfig(env({ POC_PASSWORD_LOGIN: '0', ADMIN_USER_IDS: '' }))
    expect(config.passwordLogin).toBeUndefined()
    expect(config.adminUserIds).not.toContain('admin')
    expect(resolveRoles('admin', [], { adminUserIds: config.adminUserIds, reviewerUserIds: [] }))
      .toEqual(['contributor'])
  })

  it('honours a deployment-supplied account', () => {
    const config = loadConfig(env({ POC_ADMIN_USERNAME: 'Root', POC_ADMIN_PASSWORD: 's3cret' }))
    expect(config.passwordLogin).toEqual({ username: 'Root', password: 's3cret' })
    // The bootstrap list is lower-cased, and so is the id the provider reports.
    expect(config.adminUserIds).toEqual(['root'])
  })

  it('treats an empty variable as unset, so a bare compose file boots with the default account', () => {
    const config = loadConfig(env({ POC_ADMIN_USERNAME: '', POC_ADMIN_PASSWORD: '' }))
    expect(config.passwordLogin).toEqual({ username: DEFAULT_POC_USERNAME, password: DEFAULT_POC_PASSWORD })
  })
})

describe('credentials', () => {
  it('accepts the configured pair, ignoring case and padding in the username', () => {
    expect(credentialsMatch(account(), 'admin', 'huaqiu')).toBe(true)
    expect(credentialsMatch(account(), '  ADMIN ', 'huaqiu')).toBe(true)
  })

  it('refuses a wrong password, a prefix, and a padded password', () => {
    expect(credentialsMatch(account(), 'admin', 'huaqiuu')).toBe(false)
    expect(credentialsMatch(account(), 'admin', 'huaqui')).toBe(false)
    // Passwords are compared byte for byte: no trimming, no case folding.
    expect(credentialsMatch(account(), 'admin', 'huaqiu ')).toBe(false)
    expect(credentialsMatch(account(), 'admin', 'HUAQIU')).toBe(false)
  })

  it('refuses a look-alike username', () => {
    expect(credentialsMatch(account(), 'adm', 'huaqiu')).toBe(false)
    expect(credentialsMatch(account(), 'administrator', 'huaqiu')).toBe(false)
    expect(credentialsMatch(account(), '', 'huaqiu')).toBe(false)
  })
})

describe('session cookie', () => {
  it('round-trips the account', () => {
    const token = createSessionToken(account())
    expect(readSessionToken(account(), token)).toBe('admin')
  })

  it('refuses a tampered payload', () => {
    const [version, payload, signature] = createSessionToken(account()).split('.') as [string, string, string]
    const forged = Buffer.from(JSON.stringify({ sub: 'admin', exp: 9_999_999_999 })).toString('base64url')
    expect(readSessionToken(account(), `${version}.${forged}.${signature}`)).toBeUndefined()
    expect(payload).not.toBe(forged)
  })

  it('refuses an expired session', () => {
    const issued = createSessionToken(account({ ttlSeconds: 60, now: () => 1_000_000 }))
    // Same token, one minute later.
    expect(readSessionToken(account({ now: () => 1_060_001 }), issued)).toBeUndefined()
    expect(readSessionToken(account({ now: () => 1_000_001 }), issued)).toBe('admin')
  })

  it('refuses every session already issued once the password changes', () => {
    const before = createSessionToken(account())
    // The key is derived from the credentials, so rotation is a logout — no
    // session store and no second secret to rotate.
    expect(readSessionToken(account({ password: 'different' }), before)).toBeUndefined()
  })

  it('refuses a malformed value instead of throwing', () => {
    for (const value of ['', 'v1', 'v1.abc', 'v2.abc.def', 'v1..', 'v1.abc.def', 'nonsense']) {
      expect(readSessionToken(account(), value), value).toBeUndefined()
    }
    expect(readSessionToken(account(), undefined)).toBeUndefined()
  })

  it('lasts a working day by default', () => {
    expect(POC_SESSION_TTL_SECONDS).toBe(12 * 60 * 60)
  })
})

describe('password identity provider', () => {
  it('resolves the account from the cookie', async () => {
    const provider = createPasswordIdentityProvider(account())
    const actor = await provider.resolve(withCookie(createSessionToken(account())))
    expect(actor).toEqual({ externalId: 'admin', displayName: 'Administrator', roles: ['contributor'] })
  })

  it('is anonymous without a cookie, and for a cookie it cannot verify', async () => {
    const provider = createPasswordIdentityProvider(account())
    // Anonymous rather than a refusal: an expired session should land on the
    // sign-in form, not on a 401 page.
    expect(await provider.resolve(new Request('https://marketplace.test/admin'))).toBeNull()
    expect(await provider.resolve(withCookie('v1.garbage.signature'))).toBeNull()
    expect(await provider.resolve(withCookie(createSessionToken(account({ password: 'old' }))))).toBeNull()
  })

  it('is absent from the provider chain when the account is switched off', () => {
    const off = loadConfig(env({ POC_PASSWORD_LOGIN: '0', ALLOW_DEV_IDENTITY: '0' }))
    expect(createIdentityProvider(off).name).toBe('huaqiu-validate')
  })

  it('is a fallback in the provider chain, never the primary answer', () => {
    const on = loadConfig(env({ POC_PASSWORD_LOGIN: '1', ALLOW_DEV_IDENTITY: '1' }))
    const name = createIdentityProvider(on).name
    // Last in the chain, after the token check and the dev header.
    expect(name.split('+').at(-1)).toBe('poc-password')
    expect(name.split('+')[0]).toBe('huaqiu-validate')
  })
})

describe('the POC account cannot rescue a rejected Huaqiu token', () => {
  it('refuses the request instead of falling back to the cookie', async () => {
    // A stale token *plus* a valid portal cookie is the interesting case: the
    // base provider throws, and that refusal must not be swallowed.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(JSON.stringify({ code: 200000, message: 'success', result: false }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    )
    try {
      const config = loadConfig(env({ ALLOW_DEV_IDENTITY: '0', POC_PASSWORD_LOGIN: '1' }))
      const provider = createIdentityProvider(config)
      const token = createSessionToken(config.passwordLogin!)
      const request = withCookie(token, { 'x-user-token': 'stale', 'x-huaqiu-user': 'u1' })
      await expect(provider.resolve(request)).rejects.toMatchObject({ code: 'unauthorized' })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('post-login redirect', () => {
  it('keeps a same-origin path', () => {
    expect(safeRedirectPath('/admin/plugins')).toBe('/admin/plugins')
    expect(safeRedirectPath('/admin/submissions?status=submitted')).toBe('/admin/submissions?status=submitted')
  })

  it('refuses to leave the site', () => {
    // `?next=` is attacker-controlled: these are the shapes that would hand the
    // flow to another origin.
    for (const value of ['//evil.example', '/\\evil.example', 'https://evil.example', 'evil.example', '', undefined]) {
      expect(safeRedirectPath(value), String(value)).toBe('/admin/submissions')
    }
  })

  it('refuses a value carrying a control character', () => {
    expect(safeRedirectPath('/admin\r\nSet-Cookie: x=1')).toBe('/admin/submissions')
  })
})

describe('through resolveActor', () => {
  it('gives the portal account the admin role and a persisted user row', async () => {
    const config = loadConfig(env({ ADMIN_USER_IDS: '', POC_PASSWORD_LOGIN: '1' }))
    const repository = createMemoryRepository()
    const provider = createIdentityProvider(config)
    const actor = await resolveActor(withCookie(createSessionToken(config.passwordLogin!)), repository, provider, config)
    expect(actor).toMatchObject({ externalId: 'admin', roles: expect.arrayContaining(['admin', 'reviewer']) })
    // Persisted like any other caller, so submissions it creates have an owner.
    const users = await repository.listUsers({ skip: 0, take: 10 })
    expect(users.items.map((user) => user.externalId)).toContain('admin')
  })
})
