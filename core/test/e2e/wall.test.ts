import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, exited, launch, logged, temp, until, workersPage, addPlugin, builtWorker, dataWithNotes } from './helpers.ts'

afterEach(cleanup)

const sdk = path.join(import.meta.dirname, '..', '..', 'sdk', 'index.ts').split(path.sep).join('/')

// A sandboxed plugin built with the SDK: it reads a note through the luoshu once started and keeps the answer
const hello = `
import { definePlugin } from '${sdk}'
export default definePlugin({
  start(ctx) {
    void ctx.try(ctx.luoshu.read({ path: 'notes/a.md' })).then(answer => {
      ;(globalThis as { answer?: unknown }).answer = answer
    })
  },
})
`

const read = [{ type: 'luoshu.read' as const, paths: ['**'] }]

// The install folder is empty, so no door runs, the luoshu module serves a notes folder holding notes/a.md and the gate is switched
// off, so what is under test is the wall and not a grant
async function prepared(): Promise<{ dataDir: string, installDir: string }> {
  const installDir = await temp()
  const { dataDir } = await dataWithNotes({ 'notes/a.md': 'hello from the luoshu' }, { off: ['gate'] })
  await addPlugin(dataDir, 'hello', { requires: ['luoshu'], capabilities: read }, { 'worker.js': await builtWorker(hello) }, { granted: read })
  return { dataDir, installDir }
}

describe('one call across the wall', () => {
  it('has a sandboxed worker read a note through the luoshu module in main and get its answer', async () => {
    const { dataDir, installDir } = await prepared()
    const app = await launch(dataDir, { HETU_INSTALL_DIR: installDir })
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'hello' }))
    const page = await workersPage(app, 'hello')
    await until(() => page.workers().length === 1)
    let answer: unknown
    await until(async () => {
      answer = await page.workers()[0].evaluate(() => (globalThis as { answer?: unknown }).answer)
      return answer !== undefined
    })
    expect(answer).toMatchObject({ ok: true, value: { text: 'hello from the luoshu', path: 'notes/a.md' } })
    // main froze its built-ins before the plugins manager started, and runs and quits in order with them frozen
    expect(await app.evaluate(() => [Object.isFrozen(Array.prototype), Object.isFrozen(Set.prototype)])).toEqual([true, true])
    const done = exited(app)
    await app.close()
    expect(await done).toBe(0)
    expect(await logged(dataDir, 'core.stopping')).toBe(true)
  })
})
