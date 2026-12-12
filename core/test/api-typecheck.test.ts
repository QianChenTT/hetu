import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// core/api imports only zod and its own files, by a relative path, held by .dependency-cruiser.cjs ("contract: zod alone"
// and "bundled: own files by relative path"). Its typecheck stands behind that: no Node types and no DOM, so a Node
// import or a page's global fails to compile
const api = path.join(import.meta.dirname, '..', 'api')

describe('core/api\'s typecheck', () => {
  it('loads no types and only the es2024 library, so a Node import or a DOM global fails the typecheck', () => {
    const config = JSON.parse(readFileSync(path.join(api, 'tsconfig.json'), 'utf8'))
    expect(config.compilerOptions.types).toEqual([])
    expect(config.compilerOptions.lib).toEqual(['es2024'])
    expect(config.include).toEqual(['.'])
  })

  it('is typechecked on its own by the typecheck script', () => {
    const manifest = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'package.json'), 'utf8'))
    expect(manifest.scripts.typecheck).toContain('tsc --noEmit -p api')
  })
})
