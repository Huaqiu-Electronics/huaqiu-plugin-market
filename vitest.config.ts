import { defineConfig } from 'vitest/config'
import { fileURLToPath } from 'node:url'

/**
 * Unit/integration tests run against the in-memory repositories and a stubbed
 * artifact source: no PostgreSQL and no Datastream. Live checks are separate,
 * opt-in scripts (spec §11).
 */
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    globals: false,
  },
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
})
