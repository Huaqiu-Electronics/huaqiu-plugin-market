/**
 * Upload service: the only boundary that turns request bytes into an upload.
 *
 * `POST /api/v1/uploads` accepts multipart field `file`, enforces the size
 * ceiling, proves the bytes are a supported artifact archive, hashes them, stores
 * them through the configured storage adapter and records an upload bound to the
 * caller. Submissions reference the upload by `uploadId` only — never a
 * client-supplied URL, digest or size (PRD §8.5, §8.10).
 */
import { randomBytes } from 'node:crypto'
import { paginationSchema, type UploadResponse } from '@/contracts'
import type { MarketplaceRepository } from '@/infrastructure/database/repository'
import type { UploadStorage } from '@/infrastructure/storage'
import { AppError, invalidInput } from '@/lib/errors'
import { logger } from '@/lib/logger'
import type { Actor } from '../identity/service'
import { requireActor } from '../identity/service'
import { sha512Of, verifyArtifact, type ArchiveLimits } from '../distribution/validate'

export interface UploadListResult {
  readonly items: readonly UploadResponse[]
  readonly page: number
  readonly pageSize: number
  readonly total: number
  readonly totalPages: number
}

export interface UploadService {
  create(request: Request, actor: Actor | null): Promise<UploadResponse>
  list(query: unknown, actor: Actor | null): Promise<UploadListResult>
}

export interface UploadServiceOptions {
  readonly repository: MarketplaceRepository
  readonly storage: UploadStorage
  readonly limits: ArchiveLimits
}

/** Keep a submitted filename safe for a Content-Disposition header and a URL. */
export function safeFileName(value: string | null | undefined): string {
  const base = (value ?? '')
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f"\\]/g, '')
    .trim()
    .slice(0, 200)
  return base === '' ? 'artifact.zip' : base
}

export function createUploadService(options: UploadServiceOptions): UploadService {
  const { repository, storage, limits } = options

  return {
    async create(request: Request, actor: Actor | null): Promise<UploadResponse> {
      const caller = requireActor(actor)
      const user = await repository.upsertUser({ externalId: caller.externalId, displayName: caller.displayName })

      const contentType = request.headers.get('content-type') ?? ''
      if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
        throw invalidInput('uploads must be sent as multipart/form-data with a "file" field')
      }

      let form: FormData
      try {
        form = await request.formData()
      } catch {
        throw invalidInput('the multipart body could not be read')
      }
      const file = form.get('file')
      if (file === null || typeof file === 'string') {
        throw invalidInput('the multipart field "file" is required')
      }

      // Refuse on the declared size before buffering an oversized body.
      if (file.size > limits.maxBytes) {
        throw new AppError('invalid_input', 'the uploaded file exceeds the maximum artifact size', {
          status: 413,
          details: { size: file.size, limit: limits.maxBytes },
        })
      }
      const bytes = Buffer.from(await file.arrayBuffer())
      if (bytes.length === 0) throw invalidInput('the uploaded file is empty')
      if (bytes.length > limits.maxBytes) {
        throw new AppError('invalid_input', 'the uploaded file exceeds the maximum artifact size', {
          status: 413,
          details: { size: bytes.length, limit: limits.maxBytes },
        })
      }

      // Prove the bytes are a supported artifact archive before storing them:
      // an upload that could never be submitted must not get an uploadId.
      const verified = verifyArtifact({ bytes, limits })
      const sha512 = verified.sha512

      const id = `upl_${randomBytes(12).toString('hex')}`
      const fileName = safeFileName(
        typeof (file as { name?: unknown }).name === 'string' ? ((file as { name?: string }).name ?? null) : null,
      )

      let stored: { url: string }
      try {
        stored = await storage.put({ id, fileName, bytes })
      } catch (error) {
        logger.error('upload storage failed', {
          upload: id,
          error: error instanceof Error ? error.message : String(error),
        })
        throw new AppError('internal', 'the artifact could not be stored; retry shortly')
      }

      const upload = await repository.createUpload({
        id,
        ownerId: user.id,
        fileName,
        artifactUrl: stored.url,
        sha512,
        size: bytes.length,
        kind: 'package',
      })

      logger.info('upload stored', {
        upload: upload.id,
        type: verified.type,
        name: verified.name,
        version: verified.version,
        size: upload.size,
        owner: user.externalId,
      })

      return {
        id: upload.id,
        fileName: upload.fileName,
        artifact: { url: upload.artifactUrl, sha512: upload.sha512, size: upload.size },
        createdAt: upload.createdAt.toISOString(),
      }
    },

    async list(query: unknown, actor: Actor | null): Promise<UploadListResult> {
      const caller = requireActor(actor)
      const parsed = paginationSchema.safeParse(query)
      if (!parsed.success) throw invalidInput('the query is invalid')
      const user = await repository.upsertUser({ externalId: caller.externalId, displayName: caller.displayName })
      const page = await repository.listUploads({
        ownerId: user.id,
        skip: (parsed.data.page - 1) * parsed.data.pageSize,
        take: parsed.data.pageSize,
      })
      return {
        items: page.items.map((upload) => ({
          id: upload.id,
          fileName: upload.fileName,
          artifact: { url: upload.artifactUrl, sha512: upload.sha512, size: upload.size },
          createdAt: upload.createdAt.toISOString(),
        })),
        page: parsed.data.page,
        pageSize: parsed.data.pageSize,
        total: page.total,
        totalPages: Math.max(1, Math.ceil(page.total / parsed.data.pageSize)),
      }
    },
  }
}
