import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { cruise, type IConfiguration } from 'dependency-cruiser'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// D-556 and D-557 as .dependency-cruiser.cjs holds them, proven by planting imports. Each plant is written into a copy
// of core/ and scripts/ in a temp folder, never into the repo, and the copy's node_modules links hetu-core and @hetu/sdk
// to the copy and every other package to the repo's own

const repo = path.join(import.meta.dirname, '..', '..')
const config = createRequire(import.meta.url)(path.join(repo, '.dependency-cruiser.cjs')) as Required<Pick<IConfiguration, 'forbidden' | 'required' | 'options'>>
let root = ''

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'hetu-boundaries-'))
  for (const dir of ['core', 'scripts']) {
    cpSync(path.join(repo, dir), path.join(root, dir), { recursive: true, filter: from => !/[\\/](node_modules|dist)$/.test(from) })
  }
  mkdirSync(path.join(root, 'node_modules', '@hetu'), { recursive: true })
  for (const name of readdirSync(path.join(repo, 'node_modules'))) {
    if (name !== 'hetu-core' && name !== '@hetu' && !name.startsWith('.')) symlinkSync(path.join(repo, 'node_modules', name), path.join(root, 'node_modules', name), 'junction')
  }
  symlinkSync(path.join(root, 'core'), path.join(root, 'node_modules', 'hetu-core'), 'junction')
  symlinkSync(path.join(root, 'core', 'sdk'), path.join(root, 'node_modules', '@hetu', 'sdk'), 'junction')
})

// rmSync removes a link, not what it points at
afterAll(() => rmSync(root, { recursive: true, force: true }))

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

  // One plant or more for each rule, the old hand-written tests' cases among them
  it.each([
    ['core/backend/router/bus.ts', "import { boot } from '../boot/boot.ts'", ['arrows: router', 'door: boot']],
    ['core/backend/plugins-manager/graph.ts', "import {\n  a, // the router's; own\n  type b,\n} from '../boot/boot.ts'", ['door: boot']],
    ['core/backend/runtime/planted.ts', "import { runInUtility } from '../../sdk/utility.ts'", ['arrows: runtime']],
    ['core/backend/main.ts', "import { Layer } from '../frontend/ui/open-layers.ts'", ['arrows: ui from tests alone']],
    ['core/backend/main.ts', "import { x } from '../test/shipped-files.ts'", ['tooling: not shipped']],
    ['core/frontend/lib/planted.ts', "export * from '@ariakit/react'", ['widgets: ariakit in ui alone']],
    ['core/backend/door/keeper.ts', "import { x } from 'hetu-core/lib/disk.ts'", ['arrows: door']],
    ['core/backend/door/keeper.ts', "import { x } from '@hetu/sdk/testing'", ['arrows: door', 'tooling: not shipped']],
    ['core/lib/planted.ts', "import { x } from './missing.ts'", ['arrows: lib', 'no part: imported', 'unresolved']],
    ['core/backend/newpart/x.ts', 'export const x = 1', ['no part: alone']],
    ['core/backend/newpart/x.ts', "import { isDotName } from '../../api/scope.ts'", ['no part: importing']],
    ['core/api/planted.ts', 'import type { Stats } from "node:fs"', ['contract: zod alone']],
    ['core/api/planted.ts', "import 'zod/v4/core'", ['contract: zod alone']],
    ['core/sdk/planted.ts', "import { z } from 'zod'", ['sdk: contract alone']],
  ])('refuses %s importing %j', async (file, source, rules) => {
    expect(await rulesBroken({ [file]: source })).toEqual(rules)
  })

  it.each([
    ['core/backend/plugins-manager/graph.ts', "import type { Booted } from '../boot/header.ts'"],
    ['core/frontend/editor/planted.tsx', "import { Menu } from '../ui/menu.tsx'"],
    ['core/test/planted.tsx', "import { Menu } from '../frontend/ui/menu.tsx'"],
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
