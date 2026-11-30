import { defineConfig } from 'vitest/config'
import { mergeConfig } from 'vite'
import application from './vite.config.ts'

export default mergeConfig(application, defineConfig({
  test: { include: ['tests/**/*.spec.ts', 'tests/**/*.spec.tsx'], environment: 'node', clearMocks: true, restoreMocks: true },
}))
