import { describe, expect, it } from 'vitest'
import type { StoppedMode } from '../api/actions.ts'
import { startWindows } from '../backend/runtime/start-windows.ts'

// main's start, as the plugins manager and main's windows answer it, writing down each step. past is how the wait for
// the core settles, stopped the mode the plugins manager is in by then, later a stop that comes once the core was up
function starting(options: { past?: 'up' | 'ended', stopped?: StoppedMode, later?: StoppedMode, throws?: boolean, quitting?: boolean, editor?: boolean } = {}) {
  const did: string[] = []
  let settle: () => void = () => {}
  let end: () => void = () => {}
  let fail: (err: unknown) => void = () => {}
  let stopped: StoppedMode | null = null
  let editor = options.editor ?? false
  const core = {
    start: () => new Promise<void>((resolve, reject) => {
      end = resolve
      fail = reject
    }),
    pastCore: () => new Promise<'up' | 'ended'>(resolve => { settle = () => resolve(options.past ?? 'up') }),
    stopped: () => stopped,
  }
  const run = startWindows(core, {
    quitting: () => options.quitting ?? false,
    onStopped: mode => did.push(`stopped ${mode.control}`),
    editorShown: () => editor,
    openEditor: () => {
      did.push('editor')
      editor = true
    },
    coreUp: () => did.push('check'),
    ready: () => did.push('ready'),
  })
  return {
    did, run,
    pastCore: () => {
      if (options.stopped !== undefined) stopped = options.stopped
      settle()
    },
    end: () => {
      if (options.later !== undefined) stopped = options.later
      if (options.throws === true) fail(new Error('start threw'))
      else end()
    },
  }
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0))
const gateFailed: StoppedMode = { control: 'gate', why: 'start-failed', reason: 'state-changed', again: false }

describe('the windows at start', () => {
  it('opens the editor once the core is up and the rest only once the start ended (EP-46.1)', async () => {
    const { did, pastCore, end, run } = starting()
    await settled()
    expect(did).toEqual([])
    pastCore()
    await settled()
    expect(did).toEqual(['editor', 'check'])
    end()
    await run
    expect(did).toEqual(['editor', 'check', 'ready'])
  })

  it('starts the first update check once the core is up, with a plugin still holding the start, and once alone (EP-46.4)', async () => {
    const { did, pastCore, end, run } = starting()
    pastCore()
    await settled()
    expect(did).toEqual(['editor', 'check'])
    end()
    await run
    expect(did).toEqual(['editor', 'check', 'ready'])
  })

  it('opens no second editor when one is already open once the core is up (EP-13.7)', async () => {
    const { did, pastCore, end, run } = starting({ editor: true })
    pastCore()
    end()
    await run
    expect(did).toEqual(['check', 'ready'])
  })

  it('opens no editor in the stopped mode, only the stopped mode once the start ended (EP-46.1)', async () => {
    const { did, pastCore, end, run } = starting({ past: 'ended', stopped: gateFailed })
    pastCore()
    await settled()
    expect(did).toEqual([])
    end()
    await run
    expect(did).toEqual(['stopped gate'])
  })

  it('leaves a stop that came once the core was up to the failure that told it, the editor already open (EP-46.1)', async () => {
    const { did, pastCore, end, run } = starting({ later: { ...gateFailed, why: 'failed' } })
    pastCore()
    await settled()
    end()
    await run
    expect(did).toEqual(['editor', 'check'])
  })

  it('opens nothing once a quit started (EP-46.1)', async () => {
    const { did, pastCore, end, run } = starting({ quitting: true })
    pastCore()
    end()
    await run
    expect(did).toEqual([])
  })

  it('opens no editor when the start throws before the core is up, rejecting with the throw so main\'s catch hears it (EP-46.1)', async () => {
    const { did, pastCore, end, run } = starting({ past: 'ended', throws: true })
    pastCore()
    await settled()
    expect(did).toEqual([])
    end()
    await expect(run).rejects.toThrow('start threw')
    expect(did).toEqual([])
  })

  it('opens the editor once a start that ended before the core was up ended with no stop and no throw, as before (EP-46.1)', async () => {
    const { did, pastCore, end, run } = starting({ past: 'ended' })
    pastCore()
    await settled()
    expect(did).toEqual([])
    end()
    await run
    expect(did).toEqual(['editor', 'check', 'ready'])
  })

  it('still starts the first update check, once, when a start ended before the core was up with no stop (EP-46.4)', async () => {
    const { did, pastCore, end, run } = starting({ past: 'ended' })
    pastCore()
    await settled()
    expect(did).not.toContain('check')
    end()
    await run
    expect(did.filter(step => step === 'check')).toEqual(['check'])
  })
})
