/**
 * Test ZIP builder.
 *
 * Hand-written on purpose: the negative cases the marketplace must refuse —
 * traversal names, duplicates, symlinks, junk compression ratios — are exactly the
 * ones a well-behaved zip library refuses to produce.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

export interface ZipFixtureEntry {
  /** Name written verbatim — used to build unsafe fixtures. */
  readonly name: string
  readonly data?: string | Uint8Array
  /** Unix mode recorded in the central directory; default 0o100644. */
  readonly mode?: number
  /** Directory record (trailing slash, dir mode). */
  readonly directory?: boolean
  /** Override the recorded compressed size, for ratio tests. */
  readonly compressedSizeOverride?: number
}

function toBytes(value: string | Uint8Array | undefined): Uint8Array {
  if (value === undefined) return new Uint8Array(0)
  return typeof value === 'string' ? new TextEncoder().encode(value) : value
}

/** Build a STORE-method ZIP from the given entries, in order. */
export function buildZip(entries: readonly ZipFixtureEntry[]): Buffer {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, 'utf8')
    const data = toBytes(entry.data)
    const isDirectory = entry.directory === true || entry.name.endsWith('/')
    const mode = entry.mode ?? (isDirectory ? 0o040755 : 0o100644)
    const crc = crc32(data)
    const compressed = entry.compressedSizeOverride ?? data.length

    const local = Buffer.alloc(30 + nameBytes.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0x0021, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    local.writeUInt16LE(0, 28)
    nameBytes.copy(local, 30)

    const central = Buffer.alloc(46 + nameBytes.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(0x031e, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0x0021, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(compressed, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBytes.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE((mode << 16) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    nameBytes.copy(central, 46)

    locals.push(local, Buffer.from(data))
    centrals.push(central)
    offset += local.length + data.length
  }

  const centralBytes = Buffer.concat(centrals)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)

  return Buffer.concat([...locals, centralBytes, end])
}

/** A plugin package archive with the given manifest and optional extra files. */
export function pluginZip(options: {
  readonly name: string
  readonly version: string
  readonly extra?: Record<string, string>
  readonly wrapper?: string
  readonly omitManifest?: boolean
  readonly manifestPatch?: string | null
  /** Overrides the manifest's `engines.dsh`; defaults to the product range. */
  readonly enginesDsh?: string
}): Buffer {
  const patchPath = options.manifestPatch === null ? undefined : (options.manifestPatch ?? 'cordis.patch.yml')
  const manifest: Record<string, unknown> = {
    name: options.name,
    version: options.version,
    description: 'Fixture plugin',
    type: 'module',
    main: './lib/index.mjs',
    engines: { dsh: options.enginesDsh ?? '^0.2.2-rc.1' },
    ...(patchPath === undefined ? {} : { dsh: { bundle: { patch: `./${patchPath}` } } }),
  }
  const prefix = options.wrapper === undefined ? '' : `${options.wrapper}/`
  const files: ZipFixtureEntry[] = []
  if (options.omitManifest !== true) {
    files.push({ name: `${prefix}package.json`, data: JSON.stringify(manifest) })
  }
  files.push({ name: `${prefix}lib/index.mjs`, data: 'export function apply() {}\n' })
  if (patchPath !== undefined) {
    files.push({ name: `${prefix}${patchPath}`, data: "- insert:\n    - id: fixture\n      name: 'fixture'\n" })
  }
  for (const [path, data] of Object.entries(options.extra ?? {})) {
    files.push({ name: `${prefix}${path}`, data })
  }
  return buildZip(files)
}
