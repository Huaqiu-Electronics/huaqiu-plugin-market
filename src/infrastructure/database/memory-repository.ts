/**
 * In-memory repository.
 *
 * The adapter the test suite and the local UI loop run on: no PostgreSQL, no
 * migrations, and every write synchronous between awaits so a test can assert
 * the exact state a request produced. It implements the same contract as the
 * Prisma adapter, which is what keeps the tests honest about production
 * behaviour (ordering, visibility, uniqueness).
 */
import { conflict } from '@/lib/errors'
import { compareVersions, maxVersion } from '@/lib/semver'
import type {
  AuditRecord,
  PluginRecord,
  ReviewRecord,
  Role,
  SubmissionBundle,
  SubmissionRecord,
  UserRecord,
  VersionRecord,
} from '@/modules/types'
import type {
  MarketplaceRepository,
  NewPluginInput,
  NewSubmissionInput,
  NewVersionInput,
  PluginListFilter,
  PluginListPage,
  PluginSummaryRecord,
  SubmissionListFilter,
  SubmissionListPage,
} from './repository'

interface State {
  users: UserRecord[]
  plugins: PluginRecord[]
  versions: VersionRecord[]
  submissions: SubmissionRecord[]
  reviews: ReviewRecord[]
  audits: AuditRecord[]
  sequence: number
}

function clone<T>(value: T): T {
  return structuredClone(value)
}

export interface MemoryRepository extends MarketplaceRepository {
  /** Direct read access for assertions. */
  readonly __state: State
}

export function createMemoryRepository(): MemoryRepository {
  const state: State = {
    users: [],
    plugins: [],
    versions: [],
    submissions: [],
    reviews: [],
    audits: [],
    sequence: 0,
  }

  const nextId = (prefix: string): string => {
    state.sequence += 1
    return `${prefix}_${state.sequence.toString(36)}`
  }

  const matchText = (value: string, query: string): boolean =>
    value.toLowerCase().includes(query.toLowerCase())

  const summaryOf = (plugin: PluginRecord): PluginSummaryRecord => {
    const approved = state.versions.filter(
      (version) => version.pluginId === plugin.id && version.status === 'APPROVED',
    )
    const latest = maxVersion(approved) ?? null
    const author = state.users.find((user) => user.id === plugin.authorId)
    return {
      plugin: clone(plugin),
      publisherName: author?.displayName ?? 'unknown',
      latestApprovedVersion: latest === null ? null : clone(latest),
    }
  }

  const applyPluginFilter = (filter: Omit<PluginListFilter, 'skip' | 'take'>): PluginSummaryRecord[] => {
    const query = filter.q?.trim().toLowerCase()
    return state.plugins
      .filter((plugin) => (filter.status === undefined ? true : plugin.status === filter.status))
      .filter((plugin) => (filter.visibility === undefined ? true : plugin.visibility === filter.visibility))
      .filter((plugin) => (filter.category === undefined ? true : plugin.category === filter.category))
      .filter((plugin) => filter.hasApprovedVersion !== true
        || state.versions.some((version) => version.pluginId === plugin.id && version.status === 'APPROVED'))
      .filter((plugin) =>
        query === undefined || query === ''
          ? true
          : matchText(plugin.name, query) ||
            matchText(plugin.displayName, query) ||
            matchText(plugin.description, query),
      )
      .map(summaryOf)
      .sort((a, b) => {
        switch (filter.sort) {
          case 'name':
            return a.plugin.name.localeCompare(b.plugin.name)
          case 'created':
            return b.plugin.createdAt.getTime() - a.plugin.createdAt.getTime()
          case 'updated':
          default:
            return b.plugin.updatedAt.getTime() - a.plugin.updatedAt.getTime()
        }
      })
  }

  const bundleOf = (submission: SubmissionRecord): SubmissionBundle | null => {
    const version = state.versions.find((candidate) => candidate.id === submission.versionId)
    if (version === undefined) return null
    const plugin = submission.pluginId === null
      ? null
      : state.plugins.find((candidate) => candidate.id === submission.pluginId) ?? null
    const submitter = state.users.find((user) => user.id === submission.submitterId)
    const reviews = state.reviews
      .filter((review) => review.submissionId === submission.id)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((review) => ({
        ...clone(review),
        reviewerName: state.users.find((user) => user.id === review.reviewerId)?.displayName,
      }))
    return {
      submission: clone(submission),
      version: clone(version),
      plugin: plugin === null ? null : clone(plugin),
      submitterName: submitter?.displayName ?? 'unknown',
      reviews,
    }
  }

  const repository: MemoryRepository = {
    __state: state,

    async upsertUser(input): Promise<UserRecord> {
      const existing = state.users.find((user) => user.externalId === input.externalId)
      if (existing !== undefined) {
        const updated: UserRecord = {
          ...existing,
          displayName: input.displayName,
        }
        state.users = state.users.map((user) => (user.id === existing.id ? updated : user))
        return clone(updated)
      }
      const created: UserRecord = {
        id: nextId('usr'),
        externalId: input.externalId,
        displayName: input.displayName,
        roles: ['contributor'] as readonly Role[],
      }
      state.users.push(created)
      return clone(created)
    },

    async getUserById(id) {
      const user = state.users.find((candidate) => candidate.id === id)
      return user === undefined ? null : clone(user)
    },

    async listUsers(page) {
      const items = [...state.users]
        .sort((a, b) => a.displayName.localeCompare(b.displayName))
        .slice(page.skip, page.skip + page.take)
        .map(clone)
      return { items, total: state.users.length }
    },

    async createPlugin(input: NewPluginInput): Promise<PluginRecord> {
      if (state.plugins.some((plugin) => plugin.name === input.name)) {
        throw conflict('a plugin with this name already exists', { name: input.name })
      }
      const now = new Date()
      const created: PluginRecord = {
        id: nextId('plg'),
        name: input.name,
        displayName: input.displayName,
        description: input.description,
        category: input.category,
        iconUrl: input.iconUrl,
        authorId: input.authorId,
        repositoryUrl: input.repositoryUrl,
        visibility: 'PUBLIC',
        status: 'ACTIVE',
        createdAt: now,
        updatedAt: now,
      }
      state.plugins.push(created)
      return clone(created)
    },

    async getPluginByName(name) {
      const plugin = state.plugins.find((candidate) => candidate.name === name)
      return plugin === undefined ? null : clone(plugin)
    },

    async getPluginById(id) {
      const plugin = state.plugins.find((candidate) => candidate.id === id)
      return plugin === undefined ? null : clone(plugin)
    },

    async updatePlugin(id, patch) {
      const existing = state.plugins.find((plugin) => plugin.id === id)
      if (existing === undefined) throw conflict('the plugin disappeared while updating it')
      const updated: PluginRecord = { ...existing, ...patch, updatedAt: new Date() }
      state.plugins = state.plugins.map((plugin) => (plugin.id === id ? updated : plugin))
      return clone(updated)
    },

    async listPlugins(filter: PluginListFilter): Promise<PluginListPage> {
      const matched = applyPluginFilter(filter)
      return { items: matched.slice(filter.skip, filter.skip + filter.take), total: matched.length }
    },

    async listAllPluginSummaries(filter) {
      return applyPluginFilter(filter)
    },

    async createVersion(input: NewVersionInput): Promise<VersionRecord> {
      if (state.versions.some((version) => version.pluginId === input.pluginId && version.version === input.version)) {
        throw conflict('this version already exists and a published version is immutable', {
          version: input.version,
        })
      }
      const created: VersionRecord = {
        id: nextId('ver'),
        pluginId: input.pluginId,
        version: input.version,
        description: input.description,
        artifactUrl: input.artifactUrl,
        sha512: input.sha512,
        artifactSize: input.artifactSize,
        manifest: input.manifest,
        compatibility: input.compatibility,
        status: input.status,
        createdAt: new Date(),
        publishedAt: null,
      }
      state.versions.push(created)
      return clone(created)
    },

    async getVersion(pluginId, version) {
      const found = state.versions.find(
        (candidate) => candidate.pluginId === pluginId && candidate.version === version,
      )
      return found === undefined ? null : clone(found)
    },

    async getVersionById(id) {
      const found = state.versions.find((candidate) => candidate.id === id)
      return found === undefined ? null : clone(found)
    },

    async listVersions(pluginId) {
      return state.versions
        .filter((version) => version.pluginId === pluginId)
        .sort((a, b) => (compareVersions(b.version, a.version) ?? 0))
        .map(clone)
    },

    async listApprovedVersions(pluginId) {
      return state.versions
        .filter((version) => version.pluginId === pluginId && version.status === 'APPROVED')
        .sort((a, b) => (compareVersions(b.version, a.version) ?? 0))
        .map(clone)
    },

    async getLatestApprovedVersion(pluginId) {
      const approved = await repository.listApprovedVersions(pluginId)
      return approved[0] ?? null
    },

    async updateVersion(id, patch) {
      const existing = state.versions.find((version) => version.id === id)
      if (existing === undefined) throw conflict('the version disappeared while updating it')
      if (existing.status === 'APPROVED' && patch.status !== undefined && patch.status !== 'WITHDRAWN') {
        throw conflict('a published version is immutable')
      }
      const updated: VersionRecord = { ...existing, ...patch }
      state.versions = state.versions.map((version) => (version.id === id ? updated : version))
      return clone(updated)
    },

    async createSubmission(input: NewSubmissionInput): Promise<SubmissionRecord> {
      const now = new Date()
      const created: SubmissionRecord = {
        id: nextId('sub'),
        pluginId: input.pluginId,
        versionId: input.versionId,
        submitterId: input.submitterId,
        artifactUrl: input.artifactUrl,
        artifactSha: input.artifactSha,
        metadata: input.metadata,
        status: 'SUBMITTED',
        createdAt: now,
        updatedAt: now,
      }
      state.submissions.push(created)
      return clone(created)
    },

    async getSubmissionBundle(id) {
      const submission = state.submissions.find((candidate) => candidate.id === id)
      return submission === undefined ? null : bundleOf(submission)
    },

    async listSubmissions(filter: SubmissionListFilter): Promise<SubmissionListPage> {
      const query = filter.q?.trim().toLowerCase()
      const matched = state.submissions
        .filter((submission) => (filter.status === undefined ? true : submission.status === filter.status))
        .filter((submission) => (filter.submitterId === undefined ? true : submission.submitterId === filter.submitterId))
        .filter((submission) => {
          if (query === undefined || query === '') return true
          const bundle = bundleOf(submission)
          if (bundle === null) return false
          return (
            matchText(bundle.version.version, query) ||
            matchText(bundle.plugin?.name ?? '', query) ||
            matchText(bundle.submitterName, query)
          )
        })
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      const items = matched
        .slice(filter.skip, filter.skip + filter.take)
        .map((submission) => bundleOf(submission))
        .filter((bundle): bundle is SubmissionBundle => bundle !== null)
      return { items, total: matched.length }
    },

    async updateSubmission(id, patch) {
      const existing = state.submissions.find((submission) => submission.id === id)
      if (existing === undefined) throw conflict('the submission disappeared while updating it')
      const updated: SubmissionRecord = { ...existing, ...patch, updatedAt: new Date() }
      state.submissions = state.submissions.map((submission) => (submission.id === id ? updated : submission))
      return clone(updated)
    },

    async replaceSubmissionArtifact(id, patch) {
      const existing = state.submissions.find((submission) => submission.id === id)
      if (existing === undefined) throw conflict('the submission disappeared while updating it')
      const metadata = patch.artifactSize === undefined
        ? existing.metadata
        : { ...existing.metadata, artifactSize: patch.artifactSize }
      const updated: SubmissionRecord = {
        ...existing,
        artifactUrl: patch.artifactUrl,
        artifactSha: patch.artifactSha,
        metadata,
        updatedAt: new Date(),
      }
      state.submissions = state.submissions.map((submission) => (submission.id === id ? updated : submission))
      return clone(updated)
    },

    async createReview(input): Promise<ReviewRecord> {
      const created: ReviewRecord = {
        id: nextId('rev'),
        submissionId: input.submissionId,
        reviewerId: input.reviewerId,
        decision: input.decision,
        comment: input.comment,
        createdAt: new Date(),
      }
      state.reviews.push(created)
      return clone(created)
    },

    async createAudit(input): Promise<AuditRecord> {
      const created: AuditRecord = {
        id: nextId('aud'),
        actorId: input.actorId,
        action: input.action,
        targetType: input.targetType,
        targetId: input.targetId,
        metadata: input.metadata ?? null,
        createdAt: new Date(),
      }
      state.audits.push(created)
      return clone(created)
    },

    async listAudit(target) {
      return state.audits
        .filter((audit) => audit.targetType === target.targetType && audit.targetId === target.targetId)
        .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
        .map(clone)
    },

    async transaction<T>(fn: (repository: MarketplaceRepository) => Promise<T>): Promise<T> {
      return fn(repository)
    },
  }

  return repository
}
