import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { cruise, type IConfiguration } from 'dependency-cruiser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// D-556 and D-557 as .dependency-cruiser.cjs holds them, proven by planting imports. Each plant is written into a copy
// of core/ and scripts/ in a temp folder, never into the repo. The copy's node_modules links hetu-core and @hetu/sdk to
// the copy, and one link in the folder above it gives it every other package from the repo's own

const repo = path.join(import.meta.dirname, '..', '..')
const config = createRequire(import.meta.url)(path.join(repo, '.dependency-cruiser.cjs')) as Required<Pick<IConfiguration, 'forbidden' | 'required' | 'options'>>
let temp = ''
let root = ''

// Every folder but node_modules and dist. On one volume macOS's cp clones the files and writes none of their data: beside
// runs that flush the disk, cpSync took most of a minute for what this does in about ten seconds. It skips by name at the
// top of the folder, where npm and the build put the two. Across volumes cp -c fails, so there cpSync copies
function copy(from: string, to: string): void {
  const skipped = /^(node_modules|dist)$/
  if (process.platform === 'darwin' && statSync(from).dev === statSync(path.dirname(to)).dev) {
    mkdirSync(to)
    execFileSync('/bin/cp', ['-Rc', ...readdirSync(from).filter(name => !skipped.test(name)).map(name => path.join(from, name)), to])
  } else {
    cpSync(from, to, { recursive: true, filter: each => !skipped.test(path.basename(each)) })
  }
}

beforeAll(() => {
  // The real path, as macOS's temp folder is a link and dependency-cruiser names files by their real place
  temp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hetu-boundaries-')))
  root = path.join(temp, 'repo')
  mkdirSync(path.join(root, 'node_modules', '@hetu'), { recursive: true })
  for (const dir of ['core', 'scripts']) copy(path.join(repo, dir), path.join(root, dir))
  // A package the copy's node_modules lacks is looked for in the folder above. The repo's own hetu-core and @hetu/sdk are
  // there too, but their exports name only what the copy holds, so nothing resolves through to them
  symlinkSync(path.join(repo, 'node_modules'), path.join(temp, 'node_modules'), 'junction')
  symlinkSync(path.join(root, 'core'), path.join(root, 'node_modules', 'hetu-core'), 'junction')
  symlinkSync(path.join(root, 'core', 'sdk'), path.join(root, 'node_modules', '@hetu', 'sdk'), 'junction')
})

// rmSync removes a link, not what it points at
afterAll(() => rmSync(temp, { recursive: true, force: true }))

// The rules each planted file breaks, read from where the plants start, every file restored after
async function rulesBroken(plants: Record<string, string>, start = Object.keys(plants)): Promise<string[]> {
  const before = Object.fromEntries(Object.keys(plants).map(file => {
    const full = path.join(root, file)
    return [file, existsSync(full) ? readFileSync(full, 'utf8') : null]
  }))
  try {
    for (const [file, source] of Object.entries(plants)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      writeFileSync(path.join(root, file), source)
    }
    const { output } = await cruise(start, { ...config.options, ruleSet: { forbidden: config.forbidden, required: config.required }, validate: true, baseDir: root },
      config.options.enhancedResolveOptions)
    if (typeof output === 'string') throw new Error(output)
    return [...new Set(output.summary.violations.map(violation => violation.rule.name))].sort()
  } finally {
    for (const [file, source] of Object.entries(before)) {
      if (source === null) rmSync(path.join(root, file))
      else writeFileSync(path.join(root, file), source)
    }
  }
}

describe('the import boundaries', () => {
  it('passes the copy as it is', async () => {
    expect(await rulesBroken({}, ['core', 'scripts'])).toEqual([])
  })

  // One plant or more for each rule. Every row of the hand-written tests the config replaced is here, read again by
  // dependency-cruiser: the arrows and headers, the widget library and core/api's own catches. A row that named a file
  // since gone names one that is there, since an import of no file breaks other rules too
  it.each<[string, string, string[], Record<string, string>?]>([
    ['core/backend/router/bus.ts', "import { boot } from '../boot/boot.ts'", ['arrows: router', 'header: boot']],
    ['core/backend/plugins-manager/graph.ts', "import type { Booted } from '../boot/boot.ts'", ['header: boot']],
    ['core/backend/plugins-manager/graph.ts', "import {\n  a, // the router's; own\n  type b,\n} from '../boot/boot.ts'", ['header: boot']],
    ['core/backend/runtime/windows.ts', "import { coreKeyOf } from '../../frontend/editor/store.ts'", ['arrows: runtime']],
    ['core/frontend/trusted/view.ts', "import type { Port } from '../../backend/router/header.ts'", ['arrows: page:trusted']],
    ['core/api/ids.ts', "export * from '../lib/disk.ts'", ['arrows: contract', 'contract: zod alone']],
    ['core/backend/policy/gate/gate.ts', "import { clean } from '../../../lib/clean-env.ts'", ['arrows: gate']],
    ['core/backend/providers/luoshu/luoshu.ts', "import type { Exec } from '../exec/header.ts'", ['arrows: luoshu']],
    ['core/backend/router/router.ts', "import { x } from '../../test/hold.ts'", ['arrows: router', 'tooling: not shipped']],
    ['core/frontend/trusted/planted.tsx', "import { Row } from '../editor/menu.tsx'\nexport const View = () => <p title=\"a\">it's <Row /></p>", ['arrows: page:trusted']],
    ['core/frontend/trusted/planted.tsx', "import { Menu } from '../ui/menu.tsx'", ['arrows: page:trusted']],
    ['core/frontend/lib/planted.ts', "import type { Layer } from '../ui/open-layers.ts'", ['arrows: page-lib']],
    ['core/backend/runtime/planted.ts', "import type { Layer } from '../../frontend/ui/open-layers.ts'", ['arrows: runtime']],
    ['core/backend/runtime/planted.ts', "import { runInUtility } from '../../sdk/utility.ts'", ['arrows: runtime']],
    ['core/frontend/ui/planted.tsx', "import { theme } from '../editor/theme.ts'", ['arrows: ui']],
    ['core/backend/main.ts', "import { Layer } from '../frontend/ui/open-layers.ts'", ['ui: editor and tests alone']],
    ['core/build/planted.ts', "import { Layer } from '../frontend/ui/open-layers.ts'", ['ui: editor and tests alone']],
    ['core/backend/main.ts', "import { x } from '../test/shipped-files.ts'", ['tooling: not shipped']],
    ['core/build/planted.ts', "import { x } from '../test/shipped-files.ts'", ['build: no tests']],
    ['core/sdk/build/planted.ts', "import { x } from '../../test/shipped-files.ts'", ['build: no tests']],
    ['core/frontend/editor/planted.tsx', "import { Menu } from '@ariakit/react/menu'", ['widgets: ariakit in ui alone']],
    ['core/frontend/editor/planted.ts', "import type { Store } from '@ariakit/store'", ['widgets: ariakit in ui alone']],
    ['core/frontend/lib/planted.ts', "export * from '@ariakit/react'", ['widgets: ariakit in ui alone']],
    ['core/test/planted.ts', "import '@ariakit/react'", ['widgets: ariakit in ui alone']],
    // hetu's own package names read as the parts they name
    ['core/backend/door/keeper.ts', "import { x } from 'hetu-core/lib/disk.ts'", ['arrows: door']],
    ['core/backend/door/keeper.ts', "import { x } from '@hetu/sdk/testing'", ['arrows: door', 'tooling: not shipped']],
    ['core/backend/door/keeper.ts', "import { x } from '@hetu/sdk/esbuild'", ['arrows: door', 'tooling: not shipped']],
    // A header is the part's own header.ts, not one of that name in a folder below
    ['core/backend/plugins-manager/graph.ts', "import type { X } from '../router/sub/header.ts'", ['header: router'], { 'core/backend/router/sub/header.ts': 'export type X = 1' }],
    ['core/lib/planted.ts', "import { x } from './missing.ts'", ['arrows: lib', 'no part: imported', 'unresolved']],
    ['core/backend/newpart/x.ts', 'export const x = 1', ['no part: alone']],
    ['core/backend/newpart/x.ts', "import { isDotName } from '../../api/scope.ts'", ['no part: importing']],
    // core/api imports only zod and its own files
    ['core/api/planted.ts', "import { readFile } from 'node:fs/promises'", ['bundled: own files by relative path', 'contract: zod alone']],
    ['core/api/planted.ts', "import path from 'path'", ['bundled: own files by relative path', 'contract: zod alone']],
    ['core/api/planted.ts', 'import type { Stats } from "node:fs"', ['bundled: own files by relative path', 'contract: zod alone']],
    ['core/api/planted.ts', "import {\n  retried,\n  syncDir,\n} from '../lib/disk.ts'", ['arrows: contract', 'contract: zod alone']],
    ['core/api/planted.ts', "export * from '../backend/boot/state.ts'", ['arrows: contract', 'contract: zod alone', 'header: boot']],
    ['core/api/planted.ts', "export { x } from './missing.ts'", ['arrows: contract', 'bundled: own files by relative path', 'contract: zod alone', 'no part: imported', 'unresolved']],
    ['core/api/planted.ts', "import './side-effect.js'", ['arrows: contract', 'bundled: own files by relative path', 'contract: zod alone', 'no part: imported', 'unresolved']],
    ['core/api/planted.ts', "import 'zod/v4/core'", ['contract: zod alone']],
    ['core/api/planted.ts', "const fs = await import('node:fs')", ['bundled: own files by relative path', 'contract: zod alone']],
    ['core/api/planted.ts', "const fs = require('fs')", ['bundled: own files by relative path', 'contract: zod alone']],
    ['core/api/planted.ts', "import { isDotName } from 'hetu-core/api/scope.ts'", ['bundled: own files by relative path']],
    // What a plugin bundles from the SDK imports only core/api and the SDK's own files, each by a relative path
    ['core/sdk/planted.ts', "import { z } from 'zod'", ['sdk: contract alone']],
    ['core/sdk/planted.ts', "import { isDotName } from 'hetu-core/api/scope.ts'", ['bundled: own files by relative path']],
    ['core/sdk/planted.ts', "import { x } from '@hetu/sdk/frame'", ['bundled: own files by relative path']],
  ])('refuses %s importing %j', async (file, source, rules, more = {}) => {
    expect(await rulesBroken({ [file]: source, ...more }, [file])).toEqual(rules)
  })

  it.each([
    ['core/backend/plugins-manager/graph.ts', "import type { Booted } from '../boot/header.ts'"],
    ['core/backend/wire.ts', "import { Router } from './router/router.ts'"],
    ['core/frontend/ui/menu.tsx', "import { Menu } from '@ariakit/react/menu'"],
    ['core/frontend/editor/planted.tsx', "import { Menu } from '../ui/menu.tsx'"],
    ['core/test/planted.tsx', "import { Menu } from '../frontend/ui/menu.tsx'"],
    ['core/backend/router/bus.ts', "import { pathProblem } from '../../api/scope.ts'"],
    ['core/backend/runtime/utility-child.ts', "import { runInUtility } from '../../sdk/utility.ts'"],
    ['core/backend/door/keeper.ts', "import { definePlugin } from '@hetu/sdk'"],
    ['core/api/planted.ts', "import { z } from 'zod'\nimport { isDotName } from './scope.ts'"],
    ['core/sdk/planted.ts', "import { isDotName } from '../api/scope.ts'\nimport { x } from './calls.ts'"],
  ])('lets %s import %j', async (file, source) => {
    expect(await rulesBroken({ [file]: source })).toEqual([])
  })

  it.each(['core/backend/runtime/utility-child.ts', 'core/backend/runtime/hosts.ts'])('refuses %s listed as an exception once it no longer needs it', async file => {
    expect(await rulesBroken({ [file]: 'export const x = 1' }, ['core/backend/runtime'])).toEqual([`exception still needed: ${file}`])
  })

  it('refuses a cycle of files, imports of types counted', async () => {
    expect(await rulesBroken({
      'core/lib/planted-a.ts': "import { b } from './planted-b.ts'\nexport const a = b",
      'core/lib/planted-b.ts': "import type { a } from './planted-a.ts'\nexport const b = 1",
    })).toEqual(['no cycle'])
  })
})
