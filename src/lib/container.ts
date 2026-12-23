/**
 * Composition root (v2).
 *
 * One place decides which adapters this process runs on:
 *
 * - repository: Prisma when `DATABASE_URL` is set, otherwise the file-backed POC
 *   store (or in-memory when `POC_STORE_FILE=off`).
 * - storage: local upload directory by default; replaceable behind
 *   `UploadStorage` (the seam for Huaqiu OSS / object storage).
 * - identity: see `modules/identity`.
 *
 * The graph is parked on `globalThis` so a Next dev server compiling a route for
 * the first time keeps the same repository, service instances and rate limiters.
 */
import { resolve } from 'node:path'
import { getConfig, type Config } from './config'
import { logger } from './logger'
import { createRateLimiter, type RateLimiter } from './rate-limit'
import { createPrismaRepository } from '@/infrastructure/database/prisma-repository'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { createFileRepository } from '@/infrastructure/database/file-repository'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import { createLocalUploadStorage, type UploadStorage } from '@/infrastructure/storage'
import { createCategoryService, type CategoryService } from '@/modules/categories/service'
import { createUploadService, type UploadService } from '@/modules/uploads/service'
import { createArtifactService, type ArtifactService } from '@/modules/artifacts/service'
import {
  createCatalogService,
  createUpdateService,
  type CatalogService,
} from '@/modules/catalog/service'
import { createReviewService, type ReviewService } from '@/modules/review/service'
import { createDownloadService, type DownloadService } from '@/modules/distribution/download'
import type { ArchiveLimits } from '@/modules/distribution/validate'
import { createIdentityProvider } from '@/modules/identity'
import type { IdentityProvider } from '@/modules/identity/service'

export type UpdateService = ReturnType<typeof createUpdateService>

export interface Services {
  readonly config: Config
  readonly repository: MarketplaceRepository
  readonly storage: UploadStorage
  readonly identity: IdentityProvider
  readonly categories: CategoryService
  readonly uploads: UploadService
  readonly artifacts: ArtifactService
  readonly catalog: CatalogService
  readonly updates: UpdateService
  readonly review: ReviewService
  readonly download: DownloadService
  readonly submissionLimiter: RateLimiter
  readonly identityLimiter: RateLimiter
}

const globalForServices = globalThis as typeof globalThis & { __huaqiuMarketServices?: Services }

let cached: Services | undefined

export function archiveLimitsOf(config: Config): ArchiveLimits {
  return {
    maxBytes: config.uploadMaxBytes,
    maxEntries: config.archiveMaxEntries,
    maxExpandedBytes: config.archiveMaxExpandedBytes,
    maxCompressionRatio: config.archiveMaxCompressionRatio,
  }
}

export function buildServices(
  overrides: Partial<Pick<Services, 'config' | 'repository' | 'storage' | 'identity'>> = {},
): Services {
  const config = overrides.config ?? getConfig()
  const repository = overrides.repository ?? defaultRepository(config)
  const storage =
    overrides.storage ??
    createLocalUploadStorage({
      dir: resolve(config.uploadDir),
      publicBaseUrl: config.publicBaseUrl,
      maxBytes: config.uploadMaxBytes,
    })
  const identity = overrides.identity ?? createIdentityProvider(config)
  const limits = archiveLimitsOf(config)

  const categories = createCategoryService(repository)

  return {
    config,
    repository,
    storage,
    identity,
    categories,
    uploads: createUploadService({ repository, storage, limits }),
    artifacts: createArtifactService({
      repository,
      storage,
      limits,
      categories,
      reservationTtlDays: config.reservationTtlDays,
    }),
    catalog: createCatalogService({ repository, categories }),
    updates: createUpdateService(repository),
    review: createReviewService({ repository }),
    download: createDownloadService({ repository, storage }),
    submissionLimiter: createRateLimiter(config.rateLimitSubmissionsPerMinute),
    identityLimiter: createRateLimiter(config.rateLimitIdentityPerMinute),
  }
}

function defaultRepository(config: Config): MarketplaceRepository {
  if (config.databaseUrl !== undefined) return createPrismaRepository()
  if (config.pocStoreFile !== undefined) {
    const file = resolve(config.pocStoreFile)
    logger.warn('DATABASE_URL is not set: using the file-backed POC repository', { file })
    return createFileRepository(file)
  }
  logger.warn('DATABASE_URL is not set: using the in-memory repository (data is lost on restart)')
  return createMemoryRepository()
}

/** The process-wide services, built on first use. */
export function getServices(): Services {
  cached ??= globalForServices.__huaqiuMarketServices ?? buildServices()
  globalForServices.__huaqiuMarketServices = cached
  return cached
}

/** Test seam: replace or reset the cached graph. */
export function setServicesForTesting(services: Services | undefined): void {
  cached = services
  if (services === undefined) delete globalForServices.__huaqiuMarketServices
  else globalForServices.__huaqiuMarketServices = services
}
