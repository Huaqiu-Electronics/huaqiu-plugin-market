import { describe, expect, it } from 'vitest'
import { inspectZip, normalizeZipPath, readEntryData } from '@/modules/distribution/zip'
import { readManifest } from '@/modules/distribution/manifest'
import { buildZip, pluginZip } from './support/zip'

const LIMITS = { maxEntries: 100, maxExpandedBytes: 1024 * 1024, maxCompressionRatio: 200 }

const inspectionOf = (bytes: Buffer) => inspectZip(bytes, LIMITS)

describe('archive structure', () => {
  it('reads a flat package and its single root', () => {
    const bytes = pluginZip({ name: '@fixture/plugin', version: '1.0.0' })
    const inspection = inspectionOf(bytes)
    expect(inspection.root).toBe('')
    expect(inspection.entries.map((entry) => entry.path).sort()).toEqual([
      'cordis.patch.yml',
      'lib/index.mjs',
      'package.json',
    ])
    expect(inspection.expandedBytes).toBeGreaterThan(0)
  })

  it('accepts one wrapper directory', () => {
    const bytes = pluginZip({ name: '@fixture/plugin', version: '1.0.0', wrapper: 'plugin-1.0.0' })
    expect(inspectionOf(bytes).root).toBe('plugin-1.0.0')
  })

  it('refuses two sibling roots', () => {
    const bytes = buildZip([
      { name: 'a/package.json', data: '{}' },
      { name: 'b/index.js', data: 'x' },
    ])
    expect(() => inspectionOf(bytes)).toThrow(/outside the package root|more than one package root/i)
  })

  it('refuses an empty archive', () => {
    expect(() => inspectZip(buildZip([]), LIMITS)).toThrow(/empty/i)
  })

  it('refuses a non-ZIP buffer', () => {
    expect(() => inspectZip(Buffer.from('definitely not a zip'), LIMITS)).toThrow(/not a ZIP/i)
  })
})

describe('archive safety', () => {
  it('refuses parent traversal', () => {
    const bytes = buildZip([{ name: 'pkg/../../escape.js', data: 'x' }])
    expect(() => inspectionOf(bytes)).toThrow(/traversal/i)
  })

  it('refuses absolute and drive-letter paths', () => {
    expect(() => inspectionOf(buildZip([{ name: '/etc/passwd', data: 'x' }]))).toThrow(/absolute/i)
    expect(() => inspectionOf(buildZip([{ name: 'C:/windows/x.dll', data: 'x' }]))).toThrow(/drive-letter/i)
  })

  it('refuses duplicate normalized names', () => {
    const bytes = buildZip([
      { name: 'pkg/package.json', data: '{}' },
      { name: 'pkg/./package.json', data: '{}' },
    ])
    expect(() => inspectionOf(bytes)).toThrow(/duplicate/i)
  })

  it('refuses symbolic links', () => {
    const bytes = buildZip([
      { name: 'pkg/package.json', data: '{}' },
      { name: 'pkg/link', data: '/etc/passwd', mode: 0o120777 },
    ])
    expect(() => inspectionOf(bytes)).toThrow(/symbolic link/i)
  })

  it('refuses too many entries', () => {
    const bytes = buildZip([{ name: 'a', data: 'x' }, { name: 'b', data: 'x' }, { name: 'c', data: 'x' }])
    expect(() => inspectZip(bytes, { ...LIMITS, maxEntries: 2 })).toThrow(/too many entries/i)
  })

  it('refuses an excessive compression ratio', () => {
    const bytes = buildZip([
      { name: 'package.json', data: 'x'.repeat(5000), compressedSizeOverride: 1 },
    ])
    expect(() => inspectZip(bytes, { ...LIMITS, maxCompressionRatio: 10 })).toThrow(/compression ratio/i)
  })

  it('refuses a package that expands beyond the limit', () => {
    const bytes = buildZip([{ name: 'package.json', data: 'x'.repeat(2000) }])
    expect(() => inspectZip(bytes, { ...LIMITS, maxExpandedBytes: 1000 })).toThrow(/expanded|permitted size/i)
  })

  it('normalizes a safe path', () => {
    expect(normalizeZipPath('./pkg//lib/index.js')).toBe('pkg/lib/index.js')
  })
})

describe('manifest validation', () => {
  it('reads the manifest from the archive, not from the client', () => {
    const bytes = pluginZip({ name: '@fixture/plugin', version: '2.3.4' })
    const manifest = readManifest(bytes, inspectionOf(bytes))
    expect(manifest.name).toBe('@fixture/plugin')
    expect(manifest.version).toBe('2.3.4')
    expect(manifest.bundlePatch).toBe('./cordis.patch.yml')
    expect(manifest.enginesDsh).toBe('^0.2.2-rc.1')
  })

  it('refuses an archive without package.json', () => {
    const bytes = pluginZip({ name: '@fixture/plugin', version: '1.0.0', omitManifest: true })
    expect(() => readManifest(bytes, inspectionOf(bytes))).toThrow(/package.json/i)
  })

  it('refuses a declared bundle patch that is missing', () => {
    const bytes = buildZip([
      {
        name: 'package.json',
        data: JSON.stringify({
          name: '@fixture/plugin',
          version: '1.0.0',
          dsh: { bundle: { patch: './cordis.patch.yml' } },
        }),
      },
    ])
    expect(() => readManifest(bytes, inspectionOf(bytes))).toThrow(/bundle patch/i)
  })

  it('refuses a declared entry point that is missing', () => {
    const bytes = buildZip([
      { name: 'package.json', data: JSON.stringify({ name: '@fixture/plugin', version: '1.0.0', main: './lib/x.js' }) },
    ])
    expect(() => readManifest(bytes, inspectionOf(bytes))).toThrow(/entry point/i)
  })

  it('refuses node_modules in a distributable package', () => {
    const bytes = pluginZip({
      name: '@fixture/plugin',
      version: '1.0.0',
      extra: { 'node_modules/left-pad/index.js': 'module.exports = 1' },
    })
    expect(() => readManifest(bytes, inspectionOf(bytes))).toThrow(/node_modules/i)
  })

  it('refuses a package that carries a registry credential file', () => {
    for (const file of ['.npmrc', 'nested/.yarnrc', '.netrc']) {
      const bytes = pluginZip({
        name: '@fixture/plugin',
        version: '1.0.0',
        extra: { [file]: '//registry.example/:_authToken=secret\n' },
      })
      expect(() => readManifest(bytes, inspectionOf(bytes)), file).toThrow(/credential file/i)
    }
  })

  it('refuses an unparsable engines.dsh', () => {
    const bytes = buildZip([
      {
        name: 'package.json',
        data: JSON.stringify({ name: '@fixture/plugin', version: '1.0.0', engines: { dsh: 'wat' } }),
      },
    ])
    expect(() => readManifest(bytes, inspectionOf(bytes))).toThrow(/engines.dsh/i)
  })

  it('inflates an entry and returns its bytes', () => {
    const bytes = pluginZip({ name: '@fixture/plugin', version: '1.0.0' })
    const inspection = inspectionOf(bytes)
    const entry = inspection.entries.find((candidate) => candidate.path === 'package.json')
    const data = readEntryData(bytes, entry!)
    expect(JSON.parse(data.toString('utf8')).version).toBe('1.0.0')
  })
})
