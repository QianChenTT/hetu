// A quit on a disk that stopped answering, on the driven build: main's delete of the restart marker never ends
import { describe, expect, it } from 'vitest'
import { QUIT_DEADLINES } from '../../../backend/runtime/quit.ts'
import { SETTLED } from '../../waits.ts'
import { start, until } from '../instance.ts'

describe('a quit on the driven build', () => {
  it('ends when the delete of the restart marker never does, naming the step, and the next start is as usual', async context => {
    const instance = await start(context, { profile: { name: 'quit-marker', plugins: [] } })
    const editor = await instance.editor()
    let said = ''
    instance.app.process().stderr!.on('data', chunk => { said += String(chunk) })
    const pid = await instance.app.evaluate(() => {
      const files = process.getBuiltinModule('node:fs/promises')
      const rm = files.rm
      files.rm = (file, options) => (String(file).endsWith('failed-once') ? new Promise(() => {}) : rm(file, options))
      process.getBuiltinModule('node:module').syncBuiltinESMExports()
      return process.pid
    })
    let ended = false
    void instance.ended().then(() => { ended = true })
    const asked = Date.now()
    await instance.press(editor, 'Mod+Q').catch((err: unknown) => {
      if (!/closed/i.test(String(err))) throw err
    })
    try {
      await until(() => ended, 'hetu to end', QUIT_DEADLINES.leave + SETTLED)
    } finally {
      // Main by its own pid, since Playwright can hold a shell's
      if (!ended) process.kill(pid, 'SIGKILL')
    }
    // The delete was waited on once and given up on
    expect(Date.now() - asked).toBeGreaterThanOrEqual(QUIT_DEADLINES.leave)
    expect(said.split('\n').filter(line => line.startsWith('quit: '))).toEqual([`quit: leave: no answer in ${QUIT_DEADLINES.leave} ms`])
    expect((await instance.quit()).exitCode).toBe(0)

    const again = await start(context, { after: instance, profile: { name: 'quit-marker-again', plugins: [] } })
    await again.editor()
    await again.quit()
  })
})
