import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '../..')
const manifest = JSON.parse(readFileSync(path.join(here, 'package.json'), 'utf8')) as { dependencies: Record<string, string> }
const productAliases = Object.keys(manifest.dependencies).filter(name => name.startsWith('@physicsos/')).map(name => ({
  find: name,
  replacement: path.resolve(root, 'packages', name.slice('@physicsos/'.length), 'src'),
}))

export default defineConfig({
  resolve: { alias: productAliases },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
  },
})
