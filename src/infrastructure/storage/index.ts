/**
 * Upload storage adapter.
 *
 * The only seam between the upload service and where bytes physically live.
 * The default local adapter writes ZIPs under `UPLOAD_DIR` and serves them from
 * the marketplace origin (`/api/v1/files/<uploadId>/<fileName>`), so a
 * deployment can replace it with object storage without touching verification
 * or submission logic. Bytes are written to a temp file and renamed so a
 * partial write never becomes an upload.
 */
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface UploadStorage {
  readonly kind: string
  /** Persist bytes for an upload record and return the immutable artifact URL. */
  put(input: { readonly id: string; readonly fileName: string; readonly bytes: Buffer }): Promise<{ url: string }>
  /** Read the bytes an artifact URL points at. */
  read(url: string): Promise<Buffer>
  /** Whether `url` names an artifact this storage serves. */
  owns(url: string): boolean
}

export interface LocalStorageOptions {
  readonly dir: string
  readonly publicBaseUrl: string
  readonly maxBytes: number
}

const UPLOAD_ID = /^[A-Za-z0-9_-]{4,64}$/

/** Path segment under which files are served. */
export const FILES_ROUTE_PREFIX = '/api/v1/files/'

export function createLocalUploadStorage(options: LocalStorageOptions): UploadStorage {
  const dir = resolve(options.dir)
  const base = options.publicBaseUrl.replace(/\/+$/, '')

  const idFromUrl = (url: string): string | null => {
    let parsed: URL
    try {
      parsed = new URL(url)
    } catch {
      return null
    }
    if (parsed.origin !== new URL(base).origin) return null
    if (!parsed.pathname.startsWith(FILES_ROUTE_PREFIX)) return null
    const id = parsed.pathname.slice(FILES_ROUTE_PREFIX.length).split('/')[0] ?? ''
    return UPLOAD_ID.test(id) ? id : null
  }

  return {
    kind: 'local',
    owns: (url) => idFromUrl(url) !== null,
    async put(input) {
      if (input.bytes.length > options.maxBytes) throw new Error('upload exceeds the storage size limit')
      if (!UPLOAD_ID.test(input.id)) throw new Error('invalid upload id')
      await mkdir(dir, { recursive: true })
      const target = join(dir, `${input.id}.zip`)
      const temp = join(dir, `.${input.id}-${randomUUID()}.tmp`)
      await writeFile(temp, input.bytes, { mode: 0o600 })
      await rename(temp, target)
      return { url: `${base}${FILES_ROUTE_PREFIX}${input.id}/${encodeURIComponent(input.fileName)}` }
    },
    async read(url) {
      const id = idFromUrl(url)
      if (id === null) throw new Error('not a stored artifact URL')
      return readFile(join(dir, `${id}.zip`))
    },
  }
}
