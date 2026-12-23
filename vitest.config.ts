import { defineConfig } from 'vitest/config'

// Most tests run hours of simulated time. A slow or busy server needs longer for them than vitest's 5 seconds, and there a
// test that times out stops a deploy.
export default defineConfig({ test: { include: ['test/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 60_000 } })
