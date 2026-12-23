/**
 * `GET /api/v1/files/{uploadId}/{fileName}` — serve stored upload bytes.
 *
 * The URL is an opaque, unguessable capability produced by the upload storage
 * adapter; the marketplace origin serves it so a DSH Host can download an
 * approved artifact without a second storage host. Only the canonical id in the
 * first path segment selects the object — the filename is decorative.
 */
import { getServices } from '@/lib/container'
import { FILES_ROUTE_PREFIX } from '@/infrastructure/storage'
import { invalidInput, notFound } from '@/lib/errors'
import { handle } from '@/lib/http'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

const UPLOAD_ID = /^[A-Za-z0-9_-]{4,64}$/

export async function GET(
  _request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  return handle(async () => {
    const { path } = await context.params
    const id = path[0] === undefined ? '' : decodeURIComponent(path[0])
    if (!UPLOAD_ID.test(id)) throw invalidInput('the file reference is not valid')

    const services = getServices()
    const upload = await services.repository.getUpload(id)
    if (upload === null) throw notFound('no such file')

    const url = `${services.config.publicBaseUrl}${FILES_ROUTE_PREFIX}${id}/${encodeURIComponent(upload.fileName)}`
    let bytes: Buffer
    try {
      bytes = await services.storage.read(url)
    } catch (error) {
      logger.warn('stored upload could not be read', {
        upload: id,
        error: error instanceof Error ? error.message : String(error),
      })
      throw notFound('no such file')
    }

    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        'content-type': 'application/zip',
        'content-length': String(bytes.length),
        'content-disposition': `attachment; filename="${upload.fileName.replace(/["\\\r\n]/g, '_')}"`,
        'cache-control': 'private, max-age=3600',
        'x-content-type-options': 'nosniff',
        'x-artifact-sha512': upload.sha512,
      },
    })
  })
}
