import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globalSetup: ['./test/global-setup.js'],
    fileParallelism: false,
    testTimeout: 30_000,
  },
})
