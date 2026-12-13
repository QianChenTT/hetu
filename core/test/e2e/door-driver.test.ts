import { describe, expect, it } from 'vitest'
import { pollUntil } from '../poll-until.ts'
import { CORE_ANSWER } from '../waits.ts'
import { fakeDoor } from './door-driver.ts'

// The fake door's source run with no app: a stand-in context whose door.handle call is always refused, and the one error
// the door lets out of its loop caught where the real worker would show it
describe('the fake door', () => {
  it('ends with an error saying what it waited for when the holder keeps refusing door.handle', async () => {
    const source = fakeDoor('{}', '', 400).replace(/^import .*$/m, '').replace('export default', 'return')
    const thrown: unknown[] = []
    const queueMicrotask = (run: () => void) => {
      try {
        run()
      } catch (error) {
        thrown.push(error)
      }
    }
    const definePlugin = <T>(plugin: T) => plugin
    const plugin = new Function('definePlugin', 'queueMicrotask', source)(definePlugin, queueMicrotask) as { start(ctx: unknown): void }
    plugin.start({
      has: () => true,
      incarnation: 1,
      onDeps: () => {},
      call: () => Promise.reject(Object.assign(new Error('refused'), { code: 'denied' })),
    })
    await pollUntil(() => thrown.length > 0, { timeout: CORE_ANSWER, interval: 50, what: 'the fake door to give up on door.handle' })
    expect(String(thrown[0])).toMatch(/waited 400 ms for the holder to accept door\.handle, refused with denied/)
  })
})
