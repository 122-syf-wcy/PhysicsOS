import { readFileSync } from 'node:fs'
import { createRequire, registerHooks, stripTypeScriptTypes } from 'node:module'

const repository = new URL('../../../', import.meta.url)
const require = createRequire(import.meta.url)
process.env.PHYSICSOS_COMPUTE_TEST_SOURCE = '1'

// Exercise the service and its canonical imports directly, without emitting a local build.
registerHooks({
  resolve(specifier, context, next) {
    const physicsPackage = /^@physicsos\/([a-z0-9-]+)$/.exec(specifier)?.[1]
    if (physicsPackage !== undefined) {
      return next(new URL(`packages/${physicsPackage}/src/index.ts`, repository).href, context)
    }
    return next(specifier, context)
  },
  load(url, context, next) {
    if (!url.startsWith(repository.href) || !url.endsWith('.ts')) return next(url, context)
    const contents = readFileSync(new URL(url), 'utf8')
    let source
    try {
      source = stripTypeScriptTypes(contents)
    } catch (error) {
      if (error.code !== 'ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX') throw error
      const ts = require('typescript')
      source = ts.transpileModule(contents, {
        compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
      }).outputText
    }
    return { format: 'module', source, shortCircuit: true }
  },
})
