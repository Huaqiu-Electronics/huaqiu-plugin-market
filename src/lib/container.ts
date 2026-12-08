/**
 * Composition root.
 *
 * One place decides which adapters this process runs on. Production uses
 * PostgreSQL plus the real Datastream artifact source; a checkout with no
 * `DATABASE_URL` uses the in-memory repository *and still verifies artifacts
 * over the network*, because verification is an HTTP read that needs no
 * database. Only `ARTIFACT_SOURCE=offline` turns verification off. The
 * repository choice is logged once, loudly, because "why is my data gone" must
 * never be a mystery.
 */
import { resolve } from 'node:path'
import { getConfig, type Config } from './config'
import { logger } from './logger'
import { createRateLimiter, type RateLimiter } from './rate-limit'
import { createPrismaRepository } from '@/infrastructure/database/prisma-repository'
import { createMemoryRepository } from '@/infrastructure/database/memory-repository'
import { createFileRepository } from '@/infrastructure/database/file-repository'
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

/**
 * The graph is parked on `globalThis`, not just in this module.
 *
 * A Next dev server re-evaluates the module graph when it compiles a route for
 * the first time, which used to hand the new route a *fresh* in-memory
 * repository: opening a submission detail page for the first time made that
 * submission "not found", and the queue behind it empty. `globalThis` survives
 * recompilation, so one process keeps one store. `POC_STORE_FILE` covers the
 * case that also matters: a restart.
 */
const globalForServices = globalThis as typeof globalThis & { __huaqiuMarketServices?: Services }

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
  if (config.databaseUrl !== undefined) return createPrismaRepository()
  if (config.pocStoreFile !== undefined) {
    const file = resolve(config.pocStoreFile)
    logger.warn('DATABASE_URL is not set: using the file-backed POC repository', { file })
    return createFileRepository(file)
  }
  logger.warn('DATABASE_URL is not set: using the in-memory repository (data is lost on restart)')
  return createMemoryRepository()
}

function defaultArtifactSource(config: Config): ArtifactSource {
  if (config.artifactSource === 'offline') {
    // An explicit choice, so it is worth one line: this process will refuse
    // every submission because it has no way to read the bytes.
    logger.warn('ARTIFACT_SOURCE=offline: artifact verification is disabled (every submission is refused)')
  }
  return datastreamSourceFor(config)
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
