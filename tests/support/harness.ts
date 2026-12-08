/**
 * Test harness: services on the in-memory repository with a stub artifact source.
 *
 * Every test drives the real service graph, so the rules under test are the rules
 * production runs — the only substituted pieces are the database and the network.
 */
import { loadConfig, type Config } from '@/lib/config'
import { buildServices, type Services } from '@/lib/container'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { createStubArtifactSource } from '@/modules/distribution/allowlist'
import { createDevIdentityProvider } from '@/modules/identity/providers/dev'
import { sha512Of } from '@/modules/distribution/artifact'
import type { CreateSubmissionInput } from '@/contracts'

export const TEST_ARTIFACT_URL = 'https://www.eda.cn/artifacts/fixture.zip'

export function testConfig(overrides: Partial<Record<string, string>> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: 'http://marketplace.test',
    ALLOW_DEV_IDENTITY: '1',
    ARTIFACT_ALLOWED_HOSTS: 'www.eda.cn',
    ADMIN_USER_IDS: 'admin',
    REVIEWER_USER_IDS: 'reviewer',
    RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '1000',
    RATE_LIMIT_IDENTITY_PER_MINUTE: '1000',
    ...overrides,
  } as NodeJS.ProcessEnv)
}

export interface Harness {
  readonly services: Services
  readonly config: Config
  /** Register an artifact URL the stub source will serve. */
  serve(url: string, bytes: Buffer): { url: string; sha512: string; size: number }
  /** A request carrying the given dev identity. */
  request(options: {
    readonly actor?: string
    readonly roles?: readonly string[]
    readonly method?: string
    readonly body?: unknown
    readonly url?: string
  }): Request
}

/** Build one isolated service graph. */
export function harness(envOverrides: Partial<Record<string, string>> = {}): Harness {
  const config = testConfig(envOverrides)
  const archives = new Map<string, Buffer>()
  const services = buildServices({
    config,
    repository: createMemoryRepository(),
    artifactSource: createStubArtifactSource(archives),
    identity: createDevIdentityProvider(),
  })
  return {
    services,
    config,
    serve(url, bytes) {
      archives.set(url, bytes)
      return { url, sha512: sha512Of(bytes), size: bytes.length }
    },
    request({ actor, roles, method = 'GET', body, url = 'http://marketplace.test/api/v1/plugins' }) {
      const headers = new Headers()
      if (actor !== undefined) headers.set('x-dev-user', actor)
      if (roles !== undefined) headers.set('x-dev-roles', roles.join(','))
      if (body !== undefined) headers.set('content-type', 'application/json')
      return new Request(url, {
        method,
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    },
  }
}

/** A request body that submits a fixture plugin archive. */
export function submissionBody(options: {
  readonly name: string
  readonly version: string
  readonly artifact: { url: string; sha512: string; size: number }
  readonly displayName?: string
  readonly compatibility?: { dsh?: string; minManagerVersion?: string }
  readonly releaseNotes?: string
  readonly category?: string
}): CreateSubmissionInput {
  return {
    name: options.name,
    version: options.version,
    displayName: options.displayName ?? 'Fixture Plugin',
    description: 'A fixture plugin used by the marketplace tests.',
    category: (options.category ?? 'pcb') as CreateSubmissionInput['category'],
    manifest: {
      name: options.name,
      version: options.version,
      engines: { dsh: '^0.2.2-rc.1' },
      dsh: { bundle: { patch: './cordis.patch.yml' } },
    },
    artifactUrl: options.artifact.url,
    sha512: options.artifact.sha512,
    artifactSize: options.artifact.size,
    compatibility: options.compatibility ?? {},
    ...(options.releaseNotes === undefined ? {} : { releaseNotes: options.releaseNotes }),
  }
}
