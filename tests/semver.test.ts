import { describe, expect, it } from 'vitest'
import { compareVersions, isValidRange, maxVersion, satisfies } from '@/lib/semver'

describe('version ordering', () => {
  it('orders by major, minor, patch and prerelease', () => {
    expect(compareVersions('1.0.0', '1.0.1')).toBe(-1)
    expect(compareVersions('1.2.0', '1.1.9')).toBe(1)
    expect(compareVersions('2.0.0', '1.99.99')).toBe(1)
    expect(compareVersions('1.0.0', '1.0.0')).toBe(0)
    expect(compareVersions('1.0.0-rc.1', '1.0.0')).toBe(-1)
    expect(compareVersions('1.0.0-rc.2', '1.0.0-rc.10')).toBe(-1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
    expect(compareVersions('nonsense', '1.0.0')).toBeNull()
  })

  it('picks the highest version of a list', () => {
    expect(maxVersion([{ version: '0.9.0' }, { version: '0.10.1' }, { version: '0.10.0' }])?.version)
      .toBe('0.10.1')
    expect(maxVersion([])).toBeUndefined()
  })
})

describe('range matching', () => {
  it('accepts caret ranges the way npm does', () => {
    expect(satisfies('0.2.9', '^0.2.2-rc.1')).toBe(true)
    expect(satisfies('0.3.0', '^0.2.2-rc.1')).toBe(false)
    expect(satisfies('1.4.0', '^1.2.3')).toBe(true)
    expect(satisfies('2.0.0', '^1.2.3')).toBe(false)
    expect(satisfies('0.0.4', '^0.0.3')).toBe(false)
  })

  it('accepts tilde ranges', () => {
    expect(satisfies('1.2.9', '~1.2.3')).toBe(true)
    expect(satisfies('1.3.0', '~1.2.3')).toBe(false)
  })

  it('accepts comparator conjunctions', () => {
    expect(satisfies('0.2.5', '>=0.2.0 <0.3.0')).toBe(true)
    expect(satisfies('0.3.1', '>=0.2.0 <0.3.0')).toBe(false)
    expect(satisfies('0.2.5', '>0.2.5')).toBe(false)
    expect(satisfies('0.2.6', '>0.2.5')).toBe(true)
  })

  it('requires an explicit prerelease opt-in', () => {
    // A release satisfies a prerelease range; a prerelease needs a matching core.
    expect(satisfies('0.2.2', '^0.2.2-rc.1')).toBe(true)
    expect(satisfies('0.2.3-rc.1', '^0.2.2-rc.1')).toBe(false)
    expect(satisfies('0.2.2-rc.2', '^0.2.2-rc.1')).toBe(true)
    expect(satisfies('1.0.0-rc.1', '>=1.0.0')).toBe(false)
  })

  it('treats a malformed range as unsatisfied rather than permissive', () => {
    expect(satisfies('1.0.0', 'not-a-range')).toBe(false)
    expect(satisfies('1.0.0', '')).toBe(false)
    expect(satisfies('not-a-version', '*')).toBe(false)
    expect(isValidRange('^0.2.2-rc.1')).toBe(true)
    expect(isValidRange('wat')).toBe(false)
  })
})
