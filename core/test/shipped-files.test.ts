import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { shippedFiles } from './shipped-files.ts'

// The walk every check of shipped code reads its files from, run on a planted tree

const root = mkdtempSync(path.join(tmpdir(), 'hetu-shipped-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

const plant = (...files: string[]) => {
  for (const file of files) {
    mkdirSync(path.join(root, path.dirname(file)), { recursive: true })
    writeFileSync(path.join(root, file), '')
  }
}
plant('core/api/ids.ts', 'core/lib/disk.ts', 'core/sdk/index.ts', 'core/sdk/build/esbuild.tsx', 'core/sdk/testing/view.tsx', 'core/backend/main.ts',
  'core/frontend/trusted/page.tsx', 'core/frontend/trusted/page.test.tsx', 'core/frontend/trusted/page.d.ts', 'core/frontend/trusted/trusted.css',
  'core/frontend/trusted/test/view.tsx', 'core/frontend/README.md', 'core/frontend/workers/prelude.js', 'core/test/hold.tsx')

describe('the shipped files', () => {
  it('take .tsx files with .ts files, none of them a test, a declaration, tooling or a testing helper', () => {
    expect(shippedFiles({ kinds: ['ts'], root })).toEqual([
      'core/api/ids.ts', 'core/backend/main.ts', 'core/frontend/trusted/page.tsx', 'core/lib/disk.ts', 'core/sdk/index.ts',
    ])
    expect(shippedFiles({ kinds: ['ts', 'js', 'css'], from: 'core', root })).toEqual([
      'api/ids.ts', 'backend/main.ts', 'frontend/trusted/page.tsx', 'frontend/trusted/trusted.css', 'frontend/workers/prelude.js', 'lib/disk.ts', 'sdk/index.ts',
    ])
    expect(shippedFiles({ kinds: ['css', 'md'], root })).toEqual(['core/frontend/README.md', 'core/frontend/trusted/trusted.css'])
  })

  // The checks that read one folder of the contract, the SDK or the backend read its .ts files, so none may hold a .tsx
  it('hold .tsx files in the pages only', () => {
    const outside = (tree?: string) => shippedFiles({ kinds: ['ts'], root: tree }).filter(file => file.endsWith('.tsx') && !file.startsWith('core/frontend/'))
    expect(outside()).toEqual([])
    expect(outside(root)).toEqual([])
    plant('core/api/view.tsx', 'core/backend/router/view.tsx')
    expect(outside(root)).toEqual(['core/api/view.tsx', 'core/backend/router/view.tsx'])
  })
})
