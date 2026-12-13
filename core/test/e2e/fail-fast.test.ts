import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, dataWith, drivenApp, launch } from './helpers.ts'

afterEach(cleanup)

// A packed build takes no hook, only a run from the source does
describe.skipIf(drivenApp !== undefined)('a run from the source', () => {
  it('ends with the error on stderr when main throws', async () => {
    const app = await launch(await dataWith({}))
    let stderr = ''
    app.process().stderr?.on('data', chunk => { stderr += String(chunk) })
    // close, not exit: exit can come before the stderr pipe has delivered its last chunk
    const ended = new Promise<number | null>(resolve => app.process().once('close', code => resolve(code)))
    // Looked for before anything is emitted: Electron's own listener answers an exception with an error dialog on the
    // desktop, so a run without the hook stops here and emits nothing
    expect(await app.evaluate(() => process.listeners('uncaughtException').some(listener => listener.toString().includes('main threw')))).toBe(true)
    await app.evaluate(() => { process.emit('uncaughtException', new Error('planted')) }).catch(() => {})
    // 15 s for the exit, a fast start ends well inside it
    let timer: NodeJS.Timeout | undefined
    const code = await Promise.race([ended, new Promise<string>(resolve => { timer = setTimeout(() => resolve('still running'), 15_000) })])
    clearTimeout(timer)
    expect(code).toBe(1)
    expect(stderr).toContain('main threw: Error: planted')
  })
})
