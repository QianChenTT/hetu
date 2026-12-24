import { describe, expect, it } from 'vitest'
import { pollUntil } from './poll-until.ts'
import { APP_STARTED, CORE_ANSWER } from './waits.ts'
import { fakeDoor } from './e2e/door-driver.ts'

// The fake door's source run with no app: a stand-in context whose door.handle call is always refused, and the one error
// the door lets out of its loop caught where the real worker would show it. again is the callback the door registers
// with onDeps, which the test calls to run the loop again as a change of the plugin's dependencies does
function run(giveUpMs: number) {
  const source = fakeDoor('{}', '', giveUpMs).replace(/^import .*$/m, '').replace('export default', 'return')
  const thrown: { error: unknown, at: number }[] = []
  const queueMicrotask = (run: () => void) => {
    try {
      run()
    } catch (error) {
      thrown.push({ error, at: Date.now() })
    }
  }
  const definePlugin = <T>(plugin: T) => plugin
  const plugin = new Function('definePlugin', 'queueMicrotask', source)(definePlugin, queueMicrotask) as { start(ctx: unknown): void }
  let again = () => {}
  plugin.start({
    has: () => true,
    incarnation: 1,
    onDeps: (callback: () => void) => { again = callback },
    call: () => Promise.reject(Object.assign(new Error('refused'), { code: 'denied' })),
  })
  return { thrown, again: () => again() }
}

describe('the fake door', () => {
  it('ends with an error saying what it waited for when the holder keeps refusing door.handle', async () => {
    const { thrown } = run(400)
    await pollUntil(() => thrown.length > 0, { timeout: CORE_ANSWER, interval: 50, what: 'the fake door to give up on door.handle' })
    expect(String(thrown[0]!.error)).toMatch(/waited 400 ms for the holder to accept door\.handle, refused with denied/)
  })

  it('gives a loop that runs again after giving up its whole time, not the first refusal', async () => {
    const { thrown, again } = run(400)
    await pollUntil(() => thrown.length === 1, { timeout: CORE_ANSWER, interval: 50, what: 'the fake door to give up on door.handle' })
    const restarted = Date.now()
    again()
    await pollUntil(() => thrown.length === 2, { timeout: CORE_ANSWER, interval: 50, what: 'the fake door to give up on door.handle a second time' })
    expect(thrown[1]!.at - restarted).toBeGreaterThanOrEqual(350)
  })

  it('gives up after the app starting by default, since refusals last until the holder plugin starts', () => {
    expect(fakeDoor('{}')).toContain(`> ${APP_STARTED}) {`)
  })
})
