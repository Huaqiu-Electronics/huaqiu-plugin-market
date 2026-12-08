/**
 * ZIP inspection.
 *
 * The marketplace never extracts an uploaded artifact to disk — it reads the
 * central directory, refuses anything a DSH installer would refuse, and inflates
 * exactly one entry (`package.json`) to validate the manifest. That keeps the
 * review step free of archive-write risk while still proving the artifact is a
 * real distributable package (spec §5).
 *
 * Refused, by name, below: absolute paths, drive letters, `..` segments,
 * duplicate normalized names, entries outside the single package root, symlinks
 * and other non-regular entry types, ZIP64, encrypted entries, and any archive
 * exceeding the configured count/size/ratio limits.
 *
 * Only the STORE (0) and DEFLATE (8) methods are supported: they are what the
 * DSH packager and every ordinary zip tool produce, and both inflate with
 * Node's own zlib.
 */
import { inflateRawSync } from 'node:zlib'
import { unsupportedArtifact } from '@/lib/errors'

export interface ZipEntry {
  /** Normalized POSIX path inside the archive. */
  readonly path: string
  /** Uncompressed size in bytes. */
  readonly size: number
  /** Compressed size in bytes. */
  readonly compressedSize: number
  /** 0 = STORE, 8 = DEFLATE. */
  readonly method: number
  /** Unix mode when the archive carries one, else 0. */
  readonly externalAttributes: number
  readonly localHeaderOffset: number
  readonly isDirectory: boolean
}

export interface ZipInspection {
  readonly entries: readonly ZipEntry[]
  /** Total uncompressed bytes. */
  readonly expandedBytes: number
  /** The single directory every entry lives under, or `''` for a flat archive. */
  readonly root: string
}

export interface ZipLimits {
  readonly maxEntries: number
  readonly maxExpandedBytes: number
  readonly maxCompressionRatio: number
}

const EOCD_SIGNATURE = 0x06054b50
const CENTRAL_SIGNATURE = 0x02014b50
const LOCAL_SIGNATURE = 0x04034b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const UNIX_FILE_TYPE_MASK = 0o170000
const UNIX_SYMLINK = 0o120000

/** Normalize an entry name, refusing anything that could escape an extraction root. */
export function normalizeZipPath(name: string): string {
  const unified = name.replace(/\\/g, '/')
  if (unified.trim() === '') throw unsupportedArtifact('the archive contains an entry with an empty name')
  if (unified.startsWith('/')) throw unsupportedArtifact('the archive contains an absolute path', { entry: name })
  if (/^[A-Za-z]:/.test(unified)) throw unsupportedArtifact('the archive contains a drive-letter path', { entry: name })
  if (unified.includes('\0')) throw unsupportedArtifact('the archive contains a path with a NUL byte')
  const segments = unified.split('/').filter((segment) => segment !== '' && segment !== '.')
  if (segments.some((segment) => segment === '..')) {
    throw unsupportedArtifact('the archive contains a path traversal segment', { entry: name })
  }
  if (segments.length === 0) throw unsupportedArtifact('the archive contains an entry with an empty name')
  return segments.join('/')
}

function findEndOfCentralDirectory(bytes: Buffer): number {
  // The EOCD record is 22 bytes plus an optional up-to-64KB comment.
  const minimum = 22
  const start = Math.max(0, bytes.length - minimum - 0xffff)
  for (let offset = bytes.length - minimum; offset >= start; offset -= 1) {
    if (bytes.readUInt32LE(offset) === EOCD_SIGNATURE) return offset
  }
  throw unsupportedArtifact('the artifact is not a ZIP archive')
}

/** Whether a central-directory entry is a directory record. */
function isDirectoryEntry(name: string, externalAttributes: number): boolean {
  if (name.endsWith('/')) return true
  const mode = externalAttributes >>> 16
  return (mode & UNIX_FILE_TYPE_MASK) === 0o040000
}

/**
 * Read and validate an archive's central directory.
 *
 * @param bytes - the complete archive.
 * @param limits - count, size and compression-ratio bounds.
 * @returns the entry list plus the single root directory.
 * @throws AppError `unsupported_artifact` for every structural refusal.
 */
export function inspectZip(bytes: Buffer, limits: ZipLimits): ZipInspection {
  if (bytes.length < 22) throw unsupportedArtifact('the artifact is not a ZIP archive')
  const eocd = findEndOfCentralDirectory(bytes)

  const entryCount = bytes.readUInt16LE(eocd + 10)
  const directorySize = bytes.readUInt32LE(eocd + 12)
  const directoryOffset = bytes.readUInt32LE(eocd + 16)
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw unsupportedArtifact('ZIP64 archives are not supported')
  }
  if (entryCount === 0) throw unsupportedArtifact('the archive is empty')
  if (entryCount > limits.maxEntries) {
    throw unsupportedArtifact('the archive contains too many entries', { entries: entryCount, limit: limits.maxEntries })
  }
  if (directoryOffset + directorySize > bytes.length) {
    throw unsupportedArtifact('the archive directory is truncated')
  }
  if (bytes.readUInt32LE(directoryOffset) === ZIP64_EOCD_SIGNATURE) {
    throw unsupportedArtifact('ZIP64 archives are not supported')
  }

  const entries: ZipEntry[] = []
  const seen = new Set<string>()
  let cursor = directoryOffset
  let expandedBytes = 0

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > bytes.length || bytes.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) {
      throw unsupportedArtifact('the archive directory is malformed')
    }
    const flags = bytes.readUInt16LE(cursor + 8)
    const method = bytes.readUInt16LE(cursor + 10)
    const compressedSize = bytes.readUInt32LE(cursor + 20)
    const size = bytes.readUInt32LE(cursor + 24)
    const nameLength = bytes.readUInt16LE(cursor + 28)
    const extraLength = bytes.readUInt16LE(cursor + 30)
    const commentLength = bytes.readUInt16LE(cursor + 32)
    const externalAttributes = bytes.readUInt32LE(cursor + 38)
    const localHeaderOffset = bytes.readUInt32LE(cursor + 42)
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength)
    const rawName = nameBytes.toString('utf8')

    if ((flags & 0x1) !== 0) throw unsupportedArtifact('encrypted archive entries are not supported', { entry: rawName })
    if (method !== 0 && method !== 8) {
      throw unsupportedArtifact('the archive uses an unsupported compression method', { entry: rawName, method })
    }
    if (compressedSize === 0xffffffff || size === 0xffffffff || localHeaderOffset === 0xffffffff) {
      throw unsupportedArtifact('ZIP64 archives are not supported', { entry: rawName })
    }

    const path = normalizeZipPath(rawName)
    const directory = isDirectoryEntry(rawName, externalAttributes)
    const fileType = (externalAttributes >>> 16) & UNIX_FILE_TYPE_MASK
    if (!directory && fileType === UNIX_SYMLINK) {
      throw unsupportedArtifact('the archive contains a symbolic link', { entry: rawName })
    }
    if (!directory && fileType !== 0 && fileType !== 0o100000) {
      throw unsupportedArtifact('the archive contains an unsupported entry type', { entry: rawName })
    }

    const key = directory ? `${path}/` : path
    if (seen.has(key)) throw unsupportedArtifact('the archive contains duplicate entry names', { entry: path })
    seen.add(key)

    if (!directory) {
      expandedBytes += size
      if (expandedBytes > limits.maxExpandedBytes) {
        throw unsupportedArtifact('the archive expands beyond the permitted size', {
          expandedBytes,
          limit: limits.maxExpandedBytes,
        })
      }
      if (size > 0) {
        const ratio = compressedSize === 0 ? Number.POSITIVE_INFINITY : size / compressedSize
        if (ratio > limits.maxCompressionRatio) {
          throw unsupportedArtifact('the archive entry exceeds the permitted compression ratio', {
            entry: path,
            ratio: Number.isFinite(ratio) ? Math.round(ratio) : 'infinite',
            limit: limits.maxCompressionRatio,
          })
        }
      }
    }

    entries.push({
      path,
      size,
      compressedSize,
      method,
      externalAttributes,
      localHeaderOffset,
      isDirectory: directory,
    })
    cursor += 46 + nameLength + extraLength + commentLength
  }

  return { entries, expandedBytes, root: singleRoot(entries) }
}

/**
 * The directory the package lives in: `''` for a flat archive, or the single
 * wrapper directory (`zip -r name.zip name/`).
 *
 * The root is established from `package.json`, not guessed from the entry list:
 * a package is exactly where its manifest is. Two structures are accepted — the
 * manifest at the top level, or the manifest one directory down. Deeper nesting
 * is refused because the installer would have to guess which directory is the
 * package, and any entry *outside* the root is refused because it could not
 * belong to a single package at all.
 */
function singleRoot(entries: readonly ZipEntry[]): string {
  const files = entries.filter((entry) => !entry.isDirectory)
  if (files.length === 0) throw unsupportedArtifact('the archive contains no files')

  const manifests = files
    .map((entry) => entry.path.split('/'))
    .filter((segments) => segments[segments.length - 1] === 'package.json')

  const atTop = manifests.some((segments) => segments.length === 1)
  const nested = manifests.filter((segments) => segments.length === 2)
  const deep = manifests.filter((segments) => segments.length > 2)
  if (deep.length > 0) {
    throw unsupportedArtifact('the package manifest is nested more deeply than one directory', {
      entry: deep[0]?.join('/'),
    })
  }

  const root = atTop ? '' : nested.length === 1 ? (nested[0]?.[0] as string) : ''
  if (!atTop && nested.length > 1) {
    throw unsupportedArtifact('the archive contains more than one package root', {
      roots: [...new Set(nested.map((segments) => segments[0]))].sort(),
    })
  }

  if (root !== '') {
    const outside = files.find((entry) => !entry.path.startsWith(`${root}/`))
    if (outside !== undefined) {
      throw unsupportedArtifact('the archive contains entries outside the package root', {
        entry: outside.path,
        root,
      })
    }
  }
  return root
}

/** Read one entry's bytes, inflating DEFLATE entries. */
export function readEntryData(bytes: Buffer, entry: ZipEntry): Buffer {
  if (entry.isDirectory) return Buffer.alloc(0)
  const offset = entry.localHeaderOffset
  if (offset + 30 > bytes.length || bytes.readUInt32LE(offset) !== LOCAL_SIGNATURE) {
    throw unsupportedArtifact('the archive entry header is malformed', { entry: entry.path })
  }
  const nameLength = bytes.readUInt16LE(offset + 26)
  const extraLength = bytes.readUInt16LE(offset + 28)
  const start = offset + 30 + nameLength + extraLength
  const end = start + entry.compressedSize
  if (end > bytes.length) throw unsupportedArtifact('the archive entry is truncated', { entry: entry.path })
  const raw = bytes.subarray(start, end)
  if (entry.method === 0) {
    if (raw.length !== entry.size) {
      throw unsupportedArtifact('the archive entry size does not match its directory record', { entry: entry.path })
    }
    return Buffer.from(raw)
  }
  let inflated: Buffer
  try {
    inflated = inflateRawSync(raw, { maxOutputLength: Math.max(entry.size, 1) })
  } catch {
    throw unsupportedArtifact('the archive entry could not be decompressed', { entry: entry.path })
  }
  if (inflated.length !== entry.size) {
    throw unsupportedArtifact('the archive entry size does not match its directory record', { entry: entry.path })
  }
  return inflated
}

/** Find an entry by normalized path, relative to the archive root. */
export function entryAt(inspection: ZipInspection, relativePath: string): ZipEntry | undefined {
  const wanted = inspection.root === '' ? relativePath : `${inspection.root}/${relativePath}`
  return inspection.entries.find((entry) => !entry.isDirectory && entry.path === wanted)
}
