import { mkdir, readdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Switches } from '../backend/boot/state.ts'
import type { StorageModule } from '../backend/modules/header.ts'
import { cleanup, entryFor, filesFor, harness, until, workerManifest, writeFolder } from './plugins-manager-fakes.ts'

afterEach(cleanup)

// Storage as the core holds it, keeping each clear. open throws while told to
function storageModule(opens = true) {
  const cleared: string[] = []
  const storage: StorageModule = {
    prepare: async () => ({ scope: {} }),
    perform: async () => null,
    open: () => {
      if (!opens) throw new Error('no data folder')
    },
    clear: async (kind, space) => {
      cleared.push(`${kind}/${space}`)
    },
  }
  return { cleared, storage }
}

const tool = { folder: { tool: filesFor(workerManifest('tool')) }, entries: { tool: (root: string) => entryFor(root) } }

describe('clearing a plugin’s spaces', () => {
  it('goes through storage while it is on, so the clear waits for the calls already queued on the space', async () => {
    const { cleared, storage } = storageModule()
    const made = await harness({ ...tool, modules: { storage } })
    await made.pluginsManager.start()
    await made.pluginsManager.apply({ kind: 'plugin.clearStorage', plugin: 'tool' })
    await made.pluginsManager.apply({ kind: 'plugin.reset', plugin: 'tool' })
    expect(cleared).toEqual(['storage/tool', 'storage/tool', 'cache/tool'])
  })

  it.each<[string, Switches['off'], boolean]>([
    ['switched off', ['storage'], true],
    ['failed at its start', [], false],
  ])('removes the folder itself with storage %s', async (_name, off, opens) => {
    const { cleared, storage } = storageModule(opens)
    const made = await harness({ ...tool, switches: { off }, modules: { storage } })
    await mkdir(path.join(made.dataDir, 'storage', 'tool'), { recursive: true })
    await writeFile(path.join(made.dataDir, 'storage', 'tool', 'key-a'), 'x')
    await made.pluginsManager.start()
    await made.pluginsManager.apply({ kind: 'plugin.clearStorage', plugin: 'tool' })
    expect(await readdir(path.join(made.dataDir, 'storage')).catch(() => [])).toEqual([])
    expect(cleared).toEqual([])
  })
})

// tool running and never answering stop by itself, so a test says when it has stopped
async function slowToStop() {
  const { cleared, storage } = storageModule()
  const made = await harness({
    ...tool, modules: { storage }, switches: { off: ['grant-risk-classifier'] }, behave: { tool: { stopped: false } },
    limits: { readyMs: 1000, stopGraceMs: 10_000 },
  })
  await made.pluginsManager.start()
  const half = made.runtime.half('tool')
  return { made, cleared, half }
}

describe('a change that stops a running plugin', () => {
  it('clears its storage only once it has stopped', async () => {
    const { made, cleared, half } = await slowToStop()
    const applied = made.pluginsManager.apply({ kind: 'plugin.clearStorage', plugin: 'tool' })
    await until(() => half.got('stop').length === 1)
    // Only this stop is held back, so cleanup's own takes no time
    made.runtime.behave = {}
    expect(cleared).toEqual([])
    half.send({ v: 1, kind: 'stopped' })
    await applied
    expect(cleared).toEqual(['storage/tool'])
  })

  it('clears its cache for a new version only once it has stopped', async () => {
    const { made, cleared, half } = await slowToStop()
    const dir = path.join(made.dataDir, 'staging', 'tool-next')
    await writeFolder(dir, filesFor(workerManifest('tool', { version: '1.1.0' })))
    await made.pluginsManager.update('tool', dir)
    const applied = made.pluginsManager.apply({ kind: 'plugin.update', plugin: 'tool' })
    await until(() => half.got('stop').length === 1)
    made.runtime.behave = {}
    expect(cleared).toEqual([])
    half.send({ v: 1, kind: 'stopped' })
    await applied
    expect(cleared).toEqual(['cache/tool'])
  })
})
