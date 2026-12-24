import { describe, expect, it } from 'vitest'
import { verifyArtifact, type ArchiveLimits } from '@/modules/distribution/validate'
import { buildZip, pluginZip, skillZip } from './support/zip'

const LIMITS: ArchiveLimits = {
  maxBytes: 100 * 1024 * 1024,
  maxEntries: 2_000,
  maxExpandedBytes: 400 * 1024 * 1024,
  maxCompressionRatio: 200,
}

const verify = (bytes: Buffer, claim?: Parameters<typeof verifyArtifact>[0]['claim']) =>
  verifyArtifact({ bytes, limits: LIMITS, ...(claim === undefined ? {} : { claim }) })

describe('plugin verification', () => {
  it('accepts a distributable plugin and reports its manifest and compatibility', () => {
    const result = verify(pluginZip({ name: '@test/gerber', version: '1.2.0' }))
    expect(result.type).toBe('plugin')
    expect(result.name).toBe('@test/gerber')
    expect(result.version).toBe('1.2.0')
    expect(result.compatibility).toEqual({ dsh: '^0.2.2-rc.1' })
    expect(result.manifest.name).toBe('@test/gerber')
    expect(result.sha512).toMatch(/^[a-f0-9]{128}$/)
    expect(result.size).toBeGreaterThan(0)
    expect(result.files).toContain('package.json')
    expect(result.market).toEqual({ schemaVersion: 1, type: 'plugin', name: '@test/gerber', version: '1.2.0' })
  })

  it('accepts a single wrapper directory containing the package', () => {
    const result = verify(pluginZip({ name: 'wrapped', version: '0.1.0', wrapper: 'wrapped' }))
    expect(result.name).toBe('wrapped')
    expect(result.files.every((path) => path.startsWith('wrapped/'))).toBe(true)
  })

  it('accepts a plugin with no engines.dsh requirement', () => {
    const result = verify(pluginZip({ name: 'plain', version: '1.0.0', enginesDsh: null }))
    expect(result.compatibility).toEqual({})
  })

  it('refuses an archive without huaqiu-market.json', () => {
    expect(() => verify(pluginZip({ name: 'a', version: '1.0.0', omitMarket: true }))).toThrow(/huaqiu-market\.json/)
  })

  it('refuses an unsupported schemaVersion', () => {
    expect(() =>
      verify(pluginZip({ name: 'a', version: '1.0.0', marketPatch: { schemaVersion: 2 } })),
    ).toThrow(/schemaVersion 1/)
  })

  it('refuses a marketplace type it does not know', () => {
    expect(() =>
      verify(pluginZip({ name: 'a', version: '1.0.0', marketPatch: { type: 'theme' } })),
    ).toThrow(/"plugin" or "skill"/)
  })

  it('refuses a manifest whose name or version disagrees with the marketplace metadata', () => {
    expect(() =>
      verify(pluginZip({ name: 'market-name', version: '1.0.0', manifestPatchFields: { name: 'other-name' } })),
    ).toThrow(/package name does not match/)
    expect(() =>
      verify(pluginZip({ name: 'same-name', version: '1.0.0', manifestPatchFields: { version: '1.0.1' } })),
    ).toThrow(/version does not match/)
  })

  it('refuses a missing package.json or missing entry points', () => {
    expect(() => verify(pluginZip({ name: 'a', version: '1.0.0', omitManifest: true }))).toThrow(/package\.json/)
    expect(() =>
      verify(pluginZip({ name: 'a', version: '1.0.0', manifestPatchFields: { main: './lib/missing.mjs' } })),
    ).toThrow(/entry point is missing/)
    expect(() =>
      verify(pluginZip({ name: 'a', version: '1.0.0', manifestPatch: 'missing.patch.yml' })),
    ).toThrow(/bundle patch is missing/)
  })

  it('refuses an unparsable engines.dsh range', () => {
    expect(() => verify(pluginZip({ name: 'a', version: '1.0.0', enginesDsh: 'not a range' }))).toThrow(
      /engines\.dsh/,
    )
  })

  it.each(['node_modules/pkg/index.js', '.git/config', '.env', '.env.local', '.npmrc', '.yarnrc', '.netrc', '.plugin-manager/state.json'])(
    'refuses forbidden package content: %s',
    (path) => {
      expect(() => verify(pluginZip({ name: 'a', version: '1.0.0', extra: { [path]: 'x' } }))).toThrow(
        /not a distributable package/,
      )
    },
  )

  it('refuses a second package root', () => {
    const bytes = buildZip([
      { name: 'huaqiu-market.json', data: JSON.stringify({ schemaVersion: 1, type: 'plugin', name: 'a', version: '1.0.0' }) },
      { name: 'package.json', data: JSON.stringify({ name: 'a', version: '1.0.0' }) },
      { name: 'nested/package.json', data: JSON.stringify({ name: 'nested', version: '1.0.0' }) },
    ])
    expect(() => verify(bytes)).toThrow(/more than one package root/)
  })

  it('compares the claim with the archive identity', () => {
    const bytes = pluginZip({ name: 'claimed', version: '1.0.0' })
    expect(() => verify(bytes, { type: 'skill' })).toThrow(/type does not match/)
    expect(() => verify(bytes, { name: 'someone-else' })).toThrow(/name does not match/)
    expect(() => verify(bytes, { version: '2.0.0' })).toThrow(/version does not match/)
    expect(() =>
      verify(bytes, { manifest: { name: 'other', version: '1.0.0' } }),
    ).toThrow(/manifest name disagrees/)
    expect(() => verify(bytes, { type: 'plugin', name: 'claimed', version: '1.0.0' })).not.toThrow()
  })
})

describe('skill verification', () => {
  it('accepts a skill directory with SKILL.md frontmatter and resources', () => {
    const result = verify(skillZip({ name: 'pcb-review', version: '1.1.0', extra: { 'scripts/check.py': 'print(1)\n' } }))
    expect(result.type).toBe('skill')
    expect(result.name).toBe('pcb-review')
    expect(result.version).toBe('1.1.0')
    expect(result.compatibility).toEqual({})
    expect(result.manifest.name).toBe('pcb-review')
    expect(result.manifest.description).toBe('A fixture skill used by the marketplace tests.')
    expect(result.manifest.disableModelInvocation).toBeUndefined()
    expect(result.files).toContain('pcb-review/scripts/check.py')
  })

  it('accepts a wrapped skill archive', () => {
    const result = verify(skillZip({ name: 'pcb-review', version: '1.0.0', wrapper: 'wrapped' }))
    expect(result.name).toBe('pcb-review')
  })

  it('refuses a skill whose top-level directory disagrees with the metadata', () => {
    expect(() => verify(skillZip({ name: 'pcb-review', version: '1.0.0', directory: 'other' }))).toThrow(
      /skill directory name does not match/,
    )
  })

  it('refuses extra top-level files or second directories', () => {
    expect(() =>
      verify(skillZip({ name: 'pcb-review', version: '1.0.0', rootExtra: [{ name: 'README.md', data: 'hi' }] })),
    ).toThrow(/unexpected top-level file/)
    const second = buildZip([
      { name: 'huaqiu-market.json', data: JSON.stringify({ schemaVersion: 1, type: 'skill', name: 'pcb-review', version: '1.0.0' }) },
      { name: 'pcb-review/SKILL.md', data: '---\nname: pcb-review\ndescription: d\n---\n' },
      { name: 'other/SKILL.md', data: '---\nname: other\ndescription: d\n---\n' },
    ])
    expect(() => verify(second)).toThrow(/exactly one top-level skill directory/)
  })

  it('refuses a skill without SKILL.md or without frontmatter', () => {
    expect(() => verify(skillZip({ name: 'pcb-review', version: '1.0.0', omitSkillMd: true }))).toThrow(/SKILL\.md/)
    expect(() => verify(skillZip({ name: 'pcb-review', version: '1.0.0', frontmatter: false }))).toThrow(/YAML frontmatter/)
  })

  it('refuses frontmatter identity that disagrees with directory or metadata', () => {
    const wrongName = ['---', 'name: other', 'description: x', '---', ''].join('\n')
    expect(() => verify(skillZip({ name: 'pcb-review', version: '1.0.0', skillMd: wrongName }))).toThrow(
      /SKILL\.md name does not match/,
    )
    const noDescription = ['---', 'name: pcb-review', 'description: ""', '---', ''].join('\n')
    expect(() => verify(skillZip({ name: 'pcb-review', version: '1.0.0', skillMd: noDescription }))).toThrow(
      /no description/,
    )
    const badBoolean = ['---', 'name: pcb-review', 'description: x', 'disable-model-invocation: maybe', '---', ''].join('\n')
    expect(() => verify(skillZip({ name: 'pcb-review', version: '1.0.0', skillMd: badBoolean }))).toThrow(/must be a boolean/)
  })

  it('accepts flow JSON metadata (tencent-docs style), arrays and ignores non-object metadata', () => {
    const tencentSkillMd = [
      '---',
      'name: tencent-docs',
      'description: 腾讯文档在线云文档平台',
      'homepage: https://docs.qq.com/home',
      'version: 1.0.42',
      'author: tencent-docs',
      'tags: [docs, cloud]',
      'disable-model-invocation: no',
      'metadata: {"openclaw":{"primaryEnv":"TENCENT_DOCS_TOKEN","category":"tencent"}}',
      '---',
      '',
      '# 腾讯文档',
      '',
    ].join('\n')
    const parsed = verify(skillZip({ name: 'tencent-docs', version: '1.0.42', skillMd: tencentSkillMd }))
    expect(parsed.type).toBe('skill')
    expect(parsed.manifest.metadata).toEqual({ openclaw: { primaryEnv: 'TENCENT_DOCS_TOKEN', category: 'tencent' } })
    expect(parsed.manifest['disable-model-invocation']).toBe(false)

    const nonObjectMeta = ['---', 'name: plain-meta', 'description: test', 'metadata: "not-an-object"', '---', ''].join('\n')
    const ignored = verify(skillZip({ name: 'plain-meta', version: '0.1.0', skillMd: nonObjectMeta }))
    expect(ignored.manifest.metadata).toBeUndefined()
  })

  it('refuses a skill claim with another identity', () => {
    const bytes = skillZip({ name: 'pcb-review', version: '1.0.0' })
    expect(() => verify(bytes, { type: 'skill', name: 'other-skill', version: '1.0.0' })).toThrow(/name does not match/)
    expect(() => verify(bytes, { manifest: { description: 'different' } })).toThrow(/description disagrees/)
  })
})

describe('archive safety', () => {
  it('refuses non-ZIP bytes, empty archives and malformed sizes', () => {
    expect(() => verify(Buffer.from('not a zip'))).toThrow(/not a ZIP/)
    expect(() => verify(buildZip([]))).toThrow(/empty/)
    expect(() => verify(Buffer.alloc(0))).toThrow(/empty/)
  })

  it.each(['../evil.txt', '/etc/passwd', 'C:/windows/system32', 'a/../../b', '..\\evil.txt'])(
    'refuses unsafe path %s',
    (name) => {
      const bytes = buildZip([{ name, data: 'x' }])
      expect(() => verify(bytes)).toThrow(/archive|path/)
    },
  )

  it('refuses duplicate normalized names', () => {
    const bytes = buildZip([
      { name: 'a.txt', data: 'one' },
      { name: 'a.txt', data: 'two' },
    ])
    expect(() => verify(bytes)).toThrow(/duplicate/)
  })

  it('refuses symbolic links and other non-regular entries', () => {
    const symlink = buildZip([{ name: 'link', data: 'target', mode: 0o120777 }])
    expect(() => verify(symlink)).toThrow(/symbolic link/)
    const fifo = buildZip([{ name: 'pipe', data: '', mode: 0o010644 }])
    expect(() => verify(fifo)).toThrow(/unsupported entry type/)
  })

  it('enforces entry count, expanded size and compression ratio limits', () => {
    const many = pluginZip({ name: 'a', version: '1.0.0', extra: { 'a.txt': 'a', 'b.txt': 'b' } })
    expect(() => verifyArtifact({ bytes: many, limits: { ...LIMITS, maxEntries: 2 } })).toThrow(/too many entries/)
    const big = pluginZip({ name: 'a', version: '1.0.0', extra: { 'big.txt': 'x'.repeat(1000) } })
    expect(() => verifyArtifact({ bytes: big, limits: { ...LIMITS, maxExpandedBytes: 500 } })).toThrow(/beyond the permitted size/)
    const ratio = buildZip([{ name: 'a.txt', data: 'x'.repeat(1000), compressedSizeOverride: 1 }])
    expect(() => verifyArtifact({ bytes: ratio, limits: { ...LIMITS } })).toThrow(/compression ratio/)
  })

  it('refuses archives larger than the configured byte limit', () => {
    const bytes = pluginZip({ name: 'a', version: '1.0.0' })
    expect(() => verifyArtifact({ bytes, limits: { ...LIMITS, maxBytes: 10 } })).toThrow(/permitted size/)
  })
})
