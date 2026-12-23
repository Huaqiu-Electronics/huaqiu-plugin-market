/**
 * Test harness: services on the in-memory repository with an in-memory upload
 * storage. Every test drives the real service graph, so the rules under test are
 * the rules production runs — the only substituted pieces are the database and
 * object storage.
 */
import { loadConfig, type Config } from '@/lib/config'
import { buildServices, type Services } from '@/lib/container'
import { createMemoryRepository, type MemoryRepository } from '@/infrastructure/database/memory-repository'
import type { UploadStorage } from '@/infrastructure/storage'
import { createDevIdentityProvider } from '@/modules/identity/providers/dev'
import type { Actor } from '@/modules/identity/service'
import type { Role } from '@/modules/types'
import type { UploadResponse } from '@/contracts'

export const TEST_PUBLIC_BASE_URL = 'http://marketplace.test'
export const TEST_FILES_PREFIX = '/api/v1/files/'

export interface MemoryUploadStorage extends UploadStorage {
  readonly bytes: Map<string, Buffer>
  readonly fileNames: Map<string, string>
}

/** In-memory `UploadStorage`: URLs are real marketplace-origin file URLs. */
export function createMemoryUploadStorage(maxBytes = 100 * 1024 * 1024): MemoryUploadStorage {
  const bytes = new Map<string, Buffer>()
  const fileNames = new Map<string, string>()
  const urlOf = (id: string, fileName: string): string =>
    `${TEST_PUBLIC_BASE_URL}${TEST_FILES_PREFIX}${id}/${encodeURIComponent(fileName)}`
  const idOf = (url: string): string | null => {
    const prefix = `${TEST_PUBLIC_BASE_URL}${TEST_FILES_PREFIX}`
    if (!url.startsWith(prefix)) return null
    const id = url.slice(prefix.length).split('/')[0] ?? ''
    return /^[A-Za-z0-9_-]{4,64}$/.test(id) ? id : null
  }
  return {
    kind: 'memory',
    bytes,
    fileNames,
    owns: (url) => idOf(url) !== null,
    async put(input) {
      if (input.bytes.length > maxBytes) throw new Error('upload exceeds the storage size limit')
      bytes.set(input.id, Buffer.from(input.bytes))
      fileNames.set(input.id, input.fileName)
      return { url: urlOf(input.id, input.fileName) }
    },
    async read(url) {
      const id = idOf(url)
      if (id === null) throw new Error('not a stored artifact URL')
      const found = bytes.get(id)
      if (found === undefined) throw new Error('no such object')
      return Buffer.from(found)
    },
  }
}

export function testConfig(overrides: Partial<Record<string, string>> = {}): Config {
  return loadConfig({
    NODE_ENV: 'test',
    PUBLIC_BASE_URL: TEST_PUBLIC_BASE_URL,
    ALLOW_DEV_IDENTITY: '1',
    ADMIN_USER_IDS: 'admin',
    REVIEWER_USER_IDS: 'reviewer',
    RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '1000',
    RATE_LIMIT_IDENTITY_PER_MINUTE: '1000',
    UPLOAD_DIR: '/tmp/huaqiu-market-test-uploads',
    ...overrides,
  } as NodeJS.ProcessEnv)
}

export function actorFor(id = 'alice', roles: readonly Role[] = ['contributor']): Actor {
  return {
    externalId: id,
    displayName: id === 'reviewer' ? 'Reviewer' : id === 'admin' ? 'Admin' : id[0]!.toUpperCase() + id.slice(1),
    roles,
  }
}

export interface RequestOptions {
  readonly actor?: string
  readonly method?: string
  readonly body?: unknown
  readonly url?: string
  readonly headers?: Record<string, string>
}

export interface Harness {
  readonly services: Services
  readonly config: Config
  readonly repository: MemoryRepository
  readonly storage: MemoryUploadStorage
  /** A JSON request carrying the given dev identity (when `actor` is set). */
  request(options: RequestOptions): Request
  /** A multipart upload request carrying the given dev identity. */
  uploadRequest(bytes: Buffer, options?: { actor?: string; fileName?: string }): Request
  /** Upload bytes through the upload service and return its response. */
  upload(bytes: Buffer, options?: { actor?: string; fileName?: string }): Promise<UploadResponse>
}

export function harness(envOverrides: Partial<Record<string, string>> = {}): Harness {
  const config = testConfig(envOverrides)
  const repository = createMemoryRepository()
  const storage = createMemoryUploadStorage(config.uploadMaxBytes)
  const services = buildServices({
    config,
    repository,
    storage,
    identity: createDevIdentityProvider(),
  })

  const devHeaders = (actor: string | undefined): Headers => {
    const headers = new Headers()
    if (actor !== undefined) headers.set('x-dev-user', actor)
    return headers
  }

  return {
    services,
    config,
    repository,
    storage,
    request({ actor, method = 'GET', body, url = `${TEST_PUBLIC_BASE_URL}/api/v1/artifacts`, headers }) {
      const merged = devHeaders(actor)
      for (const [key, value] of Object.entries(headers ?? {})) merged.set(key, value)
      if (body !== undefined) merged.set('content-type', 'application/json')
      return new Request(url, {
        method,
        headers: merged,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
    },
    uploadRequest(bytes, options = {}) {
      const form = new FormData()
      form.set('file', new File([new Uint8Array(bytes)], options.fileName ?? 'artifact.zip', { type: 'application/zip' }))
      return new Request(`${TEST_PUBLIC_BASE_URL}/api/v1/uploads`, {
        method: 'POST',
        headers: devHeaders(options.actor),
        body: form,
      })
    },
    async upload(bytes, options = {}) {
      const request = this.uploadRequest(bytes, options)
      return services.uploads.create(request, options.actor === undefined ? null : actorFor(options.actor))
    },
  }
}
