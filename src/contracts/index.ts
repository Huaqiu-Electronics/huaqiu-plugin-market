/**
 * Contract surface consumed by the DSH plugin and the OpenAPI document.
 *
 * Keeping one barrel means the plugin's wire types and the published spec can
 * be diffed against a single module.
 */
export * from './common'
export * from './plugin'
export * from './submission'

/** Version of the HTTP contract. Bumped only for a breaking change. */
export const API_VERSION = '1'
export const API_BASE_PATH = `/api/v${API_VERSION}`
