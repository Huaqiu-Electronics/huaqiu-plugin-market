/**
 * Test ZIP builder (v2).
 *
 * Hand-written on purpose: the negative cases the marketplace must refuse —
 * traversal names, duplicates, symlinks, junk compression ratios — are exactly
 * the ones a well-behaved zip library refuses to produce.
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

export interface PluginZipOptions {
  readonly name: string
  readonly version: string
  readonly extra?: Record<string, string>
  /** Put every entry (including `huaqiu-market.json`) under one wrapper dir. */
  readonly wrapper?: string
  readonly omitManifest?: boolean
  readonly omitMarket?: boolean
  /** `null` omits `dsh.bundle.patch` from package.json. */
  readonly manifestPatch?: string | null
  /** Overrides the manifest's `engines.dsh`; `null` omits engines entirely. */
  readonly enginesDsh?: string | null
  readonly marketPatch?: Record<string, unknown>
  readonly manifestPatchFields?: Record<string, unknown>
}

/** A plugin package archive: `huaqiu-market.json` + root `package.json` + entry files. */
export function pluginZip(options: PluginZipOptions): Buffer {
  const patchPath =
    options.manifestPatch === null ? undefined : (options.manifestPatch ?? 'cordis.patch.yml')
  const manifest: Record<string, unknown> = {
    name: options.name,
    version: options.version,
    description: 'Fixture plugin',
    type: 'module',
    main: './lib/index.mjs',
    ...(options.enginesDsh === null ? {} : { engines: { dsh: options.enginesDsh ?? '^0.2.2-rc.1' } }),
    ...(patchPath === undefined ? {} : { dsh: { bundle: { patch: `./${patchPath}` } } }),
    ...(options.manifestPatchFields ?? {}),
  }
  const market = {
    schemaVersion: 1,
    type: 'plugin',
    name: options.name,
    version: options.version,
    ...(options.marketPatch ?? {}),
  }
  const prefix = options.wrapper === undefined ? '' : `${options.wrapper}/`
  const files: ZipFixtureEntry[] = []
  if (options.omitMarket !== true) {
    files.push({ name: `${prefix}huaqiu-market.json`, data: JSON.stringify(market) })
  }
  if (options.omitManifest !== true) {
    files.push({ name: `${prefix}package.json`, data: JSON.stringify(manifest) })
  }
  files.push({ name: `${prefix}lib/index.mjs`, data: 'export function apply() {}\n' })
  // `manifestPatch` overrides the declared patch path without including the file (missing-entry fixtures).
  if (patchPath !== undefined && options.manifestPatch === undefined) {
    files.push({ name: `${prefix}${patchPath}`, data: "- insert:\n    - id: fixture\n      name: 'fixture'\n" })
  }
  for (const [path, data] of Object.entries(options.extra ?? {})) {
    files.push({ name: `${prefix}${path}`, data })
  }
  return buildZip(files)
}

export interface SkillZipOptions {
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly directory?: string
  /** Full SKILL.md content override (frontmatter included). */
  readonly skillMd?: string
  readonly extra?: Record<string, string>
  /** Extra entries appended verbatim (unsafe-case fixtures). */
  readonly rootExtra?: readonly ZipFixtureEntry[]
  readonly omitSkillMd?: boolean
  readonly omitMarket?: boolean
  readonly wrapper?: string
  readonly marketPatch?: Record<string, unknown>
  /** Include YAML frontmatter; default true. `false` writes body only. */
  readonly frontmatter?: boolean
}

/** A skill archive: `huaqiu-market.json` + `<name>/SKILL.md` (+ resources). */
export function skillZip(options: SkillZipOptions): Buffer {
  const directory = options.directory ?? options.name
  const prefix = options.wrapper === undefined ? '' : `${options.wrapper}/`
  const files: ZipFixtureEntry[] = []
  const market = {
    schemaVersion: 1,
    type: 'skill',
    name: options.name,
    version: options.version,
    ...(options.marketPatch ?? {}),
  }
  if (options.omitMarket !== true) {
    files.push({ name: `${prefix}huaqiu-market.json`, data: JSON.stringify(market) })
  }
  if (options.omitSkillMd !== true) {
    const skillMd =
      options.skillMd ??
      (options.frontmatter === false
        ? `# ${options.name}\n\nInstructions for the fixture skill.\n`
        : [
            '---',
            `name: ${options.name}`,
            `description: ${options.description ?? 'A fixture skill used by the marketplace tests.'}`,
            'whenToUse: When a test needs a skill',
            'metadata:',
            '  author: fixture',
            '  version: 1',
            'user-invocable: true',
            '---',
            '',
            `# ${options.name}`,
            '',
            'Instructions for the fixture skill.',
            '',
          ].join('\n'))
    files.push({ name: `${prefix}${directory}/SKILL.md`, data: skillMd })
  }
  for (const [path, data] of Object.entries(options.extra ?? {})) {
    files.push({ name: `${prefix}${directory}/${path}`, data })
  }
  for (const entry of options.rootExtra ?? []) {
    files.push({ ...entry, name: `${prefix}${entry.name}` })
  }
  return buildZip(files)
}
