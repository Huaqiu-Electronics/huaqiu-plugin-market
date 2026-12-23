/**
 * Contract surface consumed by the DSH plugin and the OpenAPI document.
 */
export * from './common'
export * from './artifact'
export * from './submission'
export * from './category'

/** Version of the HTTP contract. */
export const API_VERSION = '1'
export const API_BASE_PATH = `/api/v${API_VERSION}`
