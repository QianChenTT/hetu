// Run only by instance.real.test.ts in a run of its own, to see what a passed, a failed, a skipped and a hung instance leave
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { start } from '../instance.ts'

it('passes', async context => {
  const instance = await start(context, { profile: { name: 'kept-pass', plugins: [] } })
  await instance.editor()
})

it('fails', async context => {
  const instance = await start(context, { profile: { name: 'kept-fail', plugins: [] } })
  await instance.editor()
  expect('a check').toBe('failed on purpose')
})

// The quit runs to its last step, which never ends the process
it('hangs at its quit', async context => {
  const instance = await start(context, { profile: { name: 'kept-hung', plugins: [] } })
  await instance.editor()
  const pid = await instance.app.evaluate(({ app }) => {
    app.exit = () => {}
    return process.pid
  })
  await writeFile(path.join(instance.data, 'main.pid'), String(pid))
})

it('waits for memory', async context => {
  await start(context, { profile: { name: 'memory', plugins: [] }, free: () => 0.5, memoryWaitMs: 100 })
})
