import { describe, expect, it } from 'vitest'
import { pluginListQuerySchema } from '@/contracts'
import { sha512Of } from '@/modules/distribution/artifact'
import { harness, submissionBody } from './support/harness'
import { admin, contributor, publish } from './support/flow'
import { pluginZip } from './support/zip'

const query = (overrides: Record<string, unknown> = {}) =>
  pluginListQuerySchema.parse({ pageSize: '20', ...overrides })

describe('catalog visibility', () => {
  it('lists only approved versions of active plugins', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/alpha', version: '1.0.0', displayName: 'Alpha' })

    const result = await h.services.catalog.listPlugins(query())
    expect(result.items).toHaveLength(1)
    expect(result.items[0]).toMatchObject({ name: '@fixture/alpha', latestVersion: '1.0.0' })
    expect(result.totalPages).toBe(1)
  })

  it('hides a plugin whose only version is pending', async () => {
    const h = harness()
    const bytes = pluginZip({ name: '@fixture/pending', version: '1.0.0' })
    const artifact = { url: 'https://www.eda.cn/pending.zip', sha512: sha512Of(bytes), size: bytes.length }
    h.serve(artifact.url, bytes)
    await h.services.submissions.create(
      submissionBody({ name: '@fixture/pending', version: '1.0.0', artifact }),
      contributor(),
    )

    const result = await h.services.catalog.listPlugins(query())
    expect(result.items).toHaveLength(0)
    await expect(h.services.catalog.getPlugin('@fixture/pending')).rejects.toThrow(/no such plugin/i)
  })

  it('excludes a withdrawn plugin and its versions', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/beta', version: '1.0.0' })
    await h.services.review.withdrawPlugin('@fixture/beta', { reason: 'no longer maintained' }, admin())

    expect((await h.services.catalog.listPlugins(query())).items).toHaveLength(0)
    await expect(h.services.catalog.getPlugin('@fixture/beta')).rejects.toThrow(/no such plugin/i)
    await expect(
      h.services.catalog.getInstallationMetadata('@fixture/beta', '1.0.0'),
    ).rejects.toThrow(/no such plugin/i)
  })

  it('excludes a withdrawn version but keeps the plugin discoverable', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/gamma', version: '1.0.0' })
    await publish(h, { name: '@fixture/gamma', version: '2.0.0' })
    await h.services.review.withdrawVersion('@fixture/gamma', '2.0.0', {}, admin())

    const detail = await h.services.catalog.getPlugin('@fixture/gamma')
    expect(detail.versions.map((version) => version.version)).toEqual(['1.0.0'])
    expect(detail.latestVersion).toBe('1.0.0')
    await expect(
      h.services.catalog.getInstallationMetadata('@fixture/gamma', '2.0.0'),
    ).rejects.toThrow(/no such approved version/i)
  })
})

describe('catalog queries', () => {
  const seed = async () => {
    const h = harness()
    await publish(h, { name: '@fixture/pcb', version: '1.0.0', displayName: 'PCB Helper', category: 'pcb' })
    await publish(h, { name: '@fixture/lib', version: '2.0.0', displayName: 'Library Sync', category: 'library' })
    await publish(h, { name: '@fixture/mfg', version: '0.1.0', displayName: 'Fabrication', category: 'manufacturing' })
    return h
  }

  it('paginates', async () => {
    const h = await seed()
    const first = await h.services.catalog.listPlugins(query({ pageSize: '2', page: '1' }))
    expect(first.items).toHaveLength(2)
    expect(first.total).toBe(3)
    expect(first.totalPages).toBe(2)
    const second = await h.services.catalog.listPlugins(query({ pageSize: '2', page: '2' }))
    expect(second.items).toHaveLength(1)
    expect(second.items[0]?.name).not.toBe(first.items[0]?.name)
  })

  it('filters by category and keyword', async () => {
    const h = await seed()
    const byCategory = await h.services.catalog.listPlugins(query({ category: 'library' }))
    expect(byCategory.items.map((item) => item.name)).toEqual(['@fixture/lib'])

    const byKeyword = await h.services.catalog.listPlugins(query({ q: 'fabric' }))
    expect(byKeyword.items.map((item) => item.name)).toEqual(['@fixture/mfg'])
  })

  it('filters by DSH compatibility and refuses incompatible requirements', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/new', version: '1.0.0', dsh: '^0.3.0' })
    await publish(h, { name: '@fixture/current', version: '1.0.0', dsh: '^0.2.2-rc.1' })

    const onOldRuntime = await h.services.catalog.listPlugins(query({ dsh: '0.2.9' }))
    expect(onOldRuntime.items.map((item) => item.name)).toEqual(['@fixture/current'])

    const onNewRuntime = await h.services.catalog.listPlugins(query({ dsh: '0.3.1' }))
    expect(onNewRuntime.items.map((item) => item.name)).toEqual(['@fixture/new'])
  })

  it('lists a plugin on a prerelease runtime when its range covers that line', async () => {
    // The exact shape that hid a published theme from the desktop: the runtime is
    // `0.2.2-rc.1` and the plugin declares `>=0.2.0-rc.1 <0.3.0-0`. npm's
    // same-core rule alone would refuse it, because the range names 0.2.0.
    const h = harness()
    await publish(h, { name: '@fixture/theme', version: '1.0.0', dsh: '>=0.2.0-rc.1 <0.3.0-0' })

    const result = await h.services.catalog.listPlugins(query({ dsh: '0.2.2-rc.1', manager: '0.7.32' }))
    expect(result.items.map((item) => item.name)).toEqual(['@fixture/theme'])
  })

  it('filters by a minimum manager version', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/manager2', version: '1.0.0', minManagerVersion: '0.8.0' })
    await publish(h, { name: '@fixture/plain', version: '1.0.0' })

    // A plugin that pins no manager is kept: it states no requirement to violate,
    // and the Host sends its manager version on every catalog request, so reading
    // "unpinned" as "incompatible" would hide it permanently.
    const old = await h.services.catalog.listPlugins(query({ manager: '0.7.0' }))
    expect(old.items.map((item) => item.name)).toEqual(['@fixture/plain'])

    const current = await h.services.catalog.listPlugins(query({ manager: '0.8.1' }))
    expect(current.items.map((item) => item.name).sort()).toEqual(['@fixture/manager2', '@fixture/plain'])
  })

  it('keeps a plugin that declares no DSH requirement', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/unpinned', version: '1.0.0' })

    const result = await h.services.catalog.listPlugins(query({ dsh: '0.2.2-rc.1' }))
    expect(result.items.map((item) => item.name)).toEqual(['@fixture/unpinned'])
  })
})

describe('installation metadata', () => {
  it('returns immutable artifact facts for an approved version', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/delta', version: '1.2.3' })
    const metadata = await h.services.catalog.getInstallationMetadata('@fixture/delta', '1.2.3')
    expect(metadata).toMatchObject({ name: '@fixture/delta', version: '1.2.3' })
    expect(metadata.artifact.url).toMatch(/^https:\/\/www\.eda\.cn\//)
    expect(metadata.artifact.sha512).toHaveLength(128)
    expect(metadata.artifact.size).toBeGreaterThan(0)
    expect(metadata.compatibility.dsh).toBe('^0.2.2-rc.1')
    expect(metadata.manifest).toMatchObject({ name: '@fixture/delta' })
  })

  it('treats an unapproved version as missing', async () => {
    const h = harness()
    await publish(h, { name: '@fixture/epsilon', version: '1.0.0' })
    await expect(
      h.services.catalog.getInstallationMetadata('@fixture/epsilon', '2.0.0'),
    ).rejects.toThrow(/no such approved version/i)
  })
})
