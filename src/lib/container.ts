/**
 * Composition root.
 *
 * One place decides which adapters this process runs on. Production uses
 * PostgreSQL plus the real Datastream artifact source; a checkout with no
 * `DATABASE_URL` uses the in-memory repository and a stub artifact source so the
 * UI and the API can be exercised without infrastructure. The choice is logged
 * once, loudly, because "why is my data gone" must never be a mystery.
 */
import { getConfig, type Config } from './config'
import { logger } from './logger'
import { createRateLimiter, type RateLimiter } from './rate-limit'
import { createPrismaRepository } from '@/infrastructure/database/prisma-repository'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import { createCatalogService, type CatalogService } from '@/modules/catalog/service'
import { createSubmissionService, type SubmissionService } from '@/modules/submissions/service'
import { createReviewService, type ReviewService } from '@/modules/review/service'
import { datastreamSourceFor } from '@/infrastructure/datastream'
import type { ArtifactSource } from '@/modules/distribution/artifact'
import { createIdentityProvider } from '@/modules/identity'
import type { IdentityProvider } from '@/modules/identity/service'

export interface Services {
  readonly config: Config
  readonly repository: MarketplaceRepository
  readonly artifactSource: ArtifactSource
  readonly identity: IdentityProvider
  readonly catalog: CatalogService
  readonly submissions: SubmissionService
  readonly review: ReviewService
  readonly submissionLimiter: RateLimiter
  readonly identityLimiter: RateLimiter
}

let cached: Services | undefined

/**
 * Build the service graph for this process.
 *
 * @param overrides - test seam; any missing piece falls back to the environment.
 */
export function buildServices(overrides: Partial<Pick<Services, 'config' | 'repository' | 'artifactSource' | 'identity'>> = {}): Services {
  const config = overrides.config ?? getConfig()
  const repository = overrides.repository ?? defaultRepository(config)
  const artifactSource = overrides.artifactSource ?? defaultArtifactSource(config)
  const identity = overrides.identity ?? createIdentityProvider(config)

  const limits = {
    maxBytes: config.artifactMaxBytes,
    maxEntries: config.archiveMaxEntries,
    maxExpandedBytes: config.archiveMaxExpandedBytes,
    maxCompressionRatio: config.archiveMaxCompressionRatio,
  }

  return {
    config,
    repository,
    artifactSource,
    identity,
    catalog: createCatalogService(repository),
    submissions: createSubmissionService({ repository, source: artifactSource, limits }),
    review: createReviewService(repository),
    submissionLimiter: createRateLimiter(config.rateLimitSubmissionsPerMinute),
    identityLimiter: createRateLimiter(config.rateLimitIdentityPerMinute),
  }
}

function defaultRepository(config: Config): MarketplaceRepository {
  if (config.databaseUrl === undefined) {
    logger.warn('DATABASE_URL is not set: using the in-memory repository (data is lost on restart)')
    return createMemoryRepository()
  }
  return createPrismaRepository()
}

function defaultArtifactSource(config: Config): ArtifactSource {
  if (config.databaseUrl === undefined && config.nodeEnv !== 'production') {
    // Without a database there is no persisted artifact to verify against, so the
    // offline source keeps the API shape usable in local UI work. It refuses every
    // URL, which is the honest answer: nothing was uploaded here.
    logger.warn('no DATABASE_URL: artifact verification uses the offline source (every submission is refused)')
  }
  return datastreamSourceFor(config)
}

/** The process-wide services, built on first use. */
export function getServices(): Services {
  cached ??= buildServices()
  return cached
}

/** Test seam: replace or reset the cached graph. */
export function setServicesForTesting(services: Services | undefined): void {
  cached = services
}
