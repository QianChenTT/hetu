import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { afterFailure, BOX_GRACE_MS, closeBecomesQuit, DRAFT_GRACE_CAP_MS, Ending, HIDE_WITHIN_MS, QUIT_DEADLINES, QUIT_GRACE_MS, QuitRun, quitInOrder, relaunches, stoppedBox, tellStartFailed, type FailureParts } from '../backend/runtime/quit.ts'

const never = () => new Promise<void>(() => {})
const later = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

// The joined core's quit seams, writing down each call and when it settled
function parts(over: { leave?: () => Promise<void>, shutdown?: () => Promise<void>, leftovers?: () => Promise<void>, flush?: () => Promise<void>, marker?: () => Promise<void>, close?: () => void, release?: () => Promise<void> } = {}) {
  const calls: string[] = []
  let flushes = 0
  return {
    calls,
    parts: {
      leave: async () => {
        calls.push('leave')
        await (over.leave ?? (async () => {}))()
        calls.push('leave done')
      },
      pluginsManager: {
        shutdown: async () => {
          calls.push('shutdown')
          await (over.shutdown ?? (async () => {}))()
          calls.push('shutdown done')
        },
        closeStagings: async () => {
          calls.push('leftovers')
          await (over.leftovers ?? (async () => {}))()
          calls.push('leftovers done')
        },
        markerWritten: over.marker ?? (async () => {}),
      },
      router: {
        close: () => {
          calls.push('close')
          over.close?.()
        },
      },
      recording: {
        flush: async () => {
          const n = ++flushes
          calls.push(`flush ${n}`)
          await (over.flush ?? (async () => {}))()
          calls.push(`flush ${n} done`)
        },
      },
      release: async () => {
        calls.push('release')
        await (over.release ?? (async () => {}))()
        calls.push('release done')
      },
    },
  }
}

const deadlines = { leave: 50, shutdown: 50, leftovers: 50, flush: 50, release: 50 }

describe('quit', () => {
  it('runs leave, shutdown, leftovers, a flush, close, a flush and release, each waiting for the one before', async () => {
    const { calls, parts: quit } = parts({ shutdown: () => later(10), flush: () => later(5) })
    const missed = await quitInOrder(quit, deadlines)
    expect(calls).toEqual([
      'leave', 'leave done', 'shutdown', 'shutdown done', 'leftovers', 'leftovers done', 'flush 1', 'flush 1 done', 'close', 'flush 2', 'flush 2 done',
      'release', 'release done',
    ])
    expect(missed).toEqual([])
  })

  it('goes on past a step that never settles once its deadline passes and says which', async () => {
    const { calls, parts: quit } = parts({ leave: never, shutdown: never, leftovers: never, flush: never })
    const started = Date.now()
    const missed = await quitInOrder(quit, deadlines)
    expect(calls).toEqual(['leave', 'shutdown', 'leftovers', 'flush 1', 'close', 'flush 2', 'release', 'release done'])
    expect(missed).toEqual(['leave: no answer in 50 ms', 'shutdown: no answer in 50 ms', 'leftovers: no answer in 50 ms', 'flush: no answer in 50 ms', 'flush: no answer in 50 ms'])
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('waits in each flush for a restart marker being written, within the flush\'s own deadline, even when the flush threw (EP-13.157)', async () => {
    let asked = 0
    const { calls, parts: quit } = parts({ flush: () => Promise.reject(new Error('log gone')), marker: async () => {
      if (++asked === 2) return never()
      await settled()
      calls.push('marker written')
    } })
    expect(await quitInOrder(quit, deadlines)).toEqual(['flush: log gone', 'flush: no answer in 50 ms'])
    expect(asked).toBe(2)
    expect(calls.slice(-6)).toEqual(['flush 1', 'marker written', 'close', 'flush 2', 'release', 'release done'])
  })

  it('goes on past a step that throws and says why', async () => {
    const { calls, parts: quit } = parts({
      shutdown: () => Promise.reject(new Error('broken')),
      close: () => {
        throw new Error('closed twice')
      },
    })
    const missed = await quitInOrder(quit, deadlines)
    expect(calls.at(-1)).toBe('release done')
    expect(missed).toEqual(['shutdown: broken', 'close: closed twice'])
  })
})

describe('closing the editor window', () => {
  it('quits the way Quit does on every close, the trusted window open or not, so the page keeps its drafts first', () => {
    expect(closeBecomesQuit({ byMain: false, quitting: false, failing: false })).toBe('quit')
  })

  it('holds a close during a quit or a failure, which closes the window itself once its grace ends', () => {
    expect(closeBecomesQuit({ byMain: false, quitting: true, failing: false })).toBe('hold')
    expect(closeBecomesQuit({ byMain: false, quitting: false, failing: true })).toBe('hold')
  })

  it('lets a close main makes itself go on, as Quit closing the windows and the stopped mode leaving only the trusted window', () => {
    expect(closeBecomesQuit({ byMain: true, quitting: true, failing: false })).toBe('close')
    expect(closeBecomesQuit({ byMain: true, quitting: false, failing: true })).toBe('close')
  })
})

// Electron's quit as main runs it: a window's close() raises its close event at once, and app.quit() raises
// before-quit at once, the harshest timing either can have
function electronLike(options: { announced: boolean, editors?: number, announce?: () => void, wait?: (ms: number) => Promise<void> }) {
  const did: string[] = []
  let grace: (() => void) | null = null
  type Fake = { name: string, closed: boolean, hidden: boolean, close(): void, hide(): void, isDestroyed(): boolean }
  const windows: Fake[] = []
  const run: QuitRun<Fake> = new QuitRun<Fake>({
    windows: () => windows,
    hideApp: () => { did.push('hide app') },
    editors: () => options.editors ?? 1,
    graced: () => options.announced,
    announce: () => {
      did.push('announce')
      options.announce?.()
    },
    wait: ms => {
      did.push(`wait ${ms}`)
      return options.wait?.(ms) ?? new Promise<void>(resolve => { grace = resolve })
    },
    finish: async () => { did.push('shutdown') },
    exit: err => { did.push(err === null ? 'exit' : `exit ${String(err)}`) },
    quit: () => {
      did.push('before-quit')
      run.start()
    },
  })
  const editor: Fake = {
    name: 'editor',
    closed: false,
    hidden: false,
    close() {
      let prevented = false
      run.editorClosing(editor, { preventDefault: () => { prevented = true } })
      if (!prevented) editor.closed = true
    },
    hide() {
      did.push('hide editor')
      editor.hidden = true
    },
    isDestroyed: () => editor.closed,
  }
  windows.push(editor)
  // The trusted window, open beside the editor
  const opened = (name: string): Fake => {
    const window: Fake = {
      name, closed: false, hidden: false,
      close() { window.closed = true },
      hide() {
        did.push(`hide ${name}`)
        window.hidden = true
      },
      isDestroyed: () => window.closed,
    }
    windows.push(window)
    return window
  }
  return { run, editor, did, opened, endGrace: () => grace?.() }
}

afterEach(() => { vi.useRealTimers() })

const settled = () => new Promise(resolve => setTimeout(resolve, 0))
// The editor window's load, the one caller whose drafts-kept answer counts
const editorCaller: Caller = { kind: 'window', role: 'editor', n: 1 }

describe('a quit and the editor window closing', () => {
  it('turns a human close into the one quit, which closes the window after the draft grace', async () => {
    const { editor, did, endGrace } = electronLike({ announced: true })
    editor.close()
    expect(editor.closed).toBe(false)
    await settled()
    expect(did).toEqual(['before-quit', 'hide app', 'hide editor', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`])
    endGrace()
    await settled()
    expect(editor.closed).toBe(true)
    expect(did).toEqual(['before-quit', 'hide app', 'hide editor', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`, 'shutdown', 'exit'])
  })

  it('holds a human close during the grace and starts no second quit, so the grace runs out in full', async () => {
    const { editor, did, endGrace } = electronLike({ announced: true })
    editor.close()
    await settled()
    editor.close()
    expect(editor.closed).toBe(false)
    endGrace()
    await settled()
    expect(editor.closed).toBe(true)
    expect(did.filter(step => step === 'before-quit' || step === 'shutdown')).toEqual(['before-quit', 'shutdown'])
  })

  it('closes the windows itself with no grace after a failure and starts no second quit or shutdown', async () => {
    const { run, editor, did } = electronLike({ announced: false })
    run.start()
    run.start()
    await settled()
    expect(editor.closed).toBe(true)
    expect(did).toEqual(['shutdown', 'exit'])
  })

  it('holds a human close once a failure is on its way to quitting, which keeps its exit code and its start again', async () => {
    const { run, editor, did } = electronLike({ announced: false })
    run.failed()
    editor.close()
    await settled()
    expect(editor.closed).toBe(false)
    expect(did).toEqual([])
  })

  it('hides the app and then every window as the quit starts, before it tells them, and closes them once the grace ends (EP-46.1, EP-23.16)', async () => {
    const { run, editor, did, opened, endGrace } = electronLike({ announced: true })
    const trusted = opened('trusted')
    run.start()
    // With no turn between, so nothing later in the quit can keep a window on the screen
    expect(did).toEqual(['hide app', 'hide editor', 'hide trusted'])
    await settled()
    expect(did).toEqual(['hide app', 'hide editor', 'hide trusted', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`])
    expect([editor.hidden, trusted.hidden]).toEqual([true, true])
    expect([editor.closed, trusted.closed]).toEqual([false, false])
    endGrace()
    await settled()
    expect([editor.closed, trusted.closed]).toEqual([true, true])
  })

  it('hides neither the app nor a window it gives no grace, closing them at once instead (EP-46.1, EP-23.16)', async () => {
    const { run, editor, did } = electronLike({ announced: false })
    run.start()
    await settled()
    expect(editor.hidden).toBe(false)
    expect(editor.closed).toBe(true)
    expect(did).toEqual(['shutdown', 'exit'])
  })

  it('goes on before the grace ends once the editor said its drafts are kept (EP-46.1)', async () => {
    const { run, editor, did } = electronLike({ announced: true })
    run.start()
    await settled()
    run.draftsKept(editorCaller)
    await settled()
    expect(editor.closed).toBe(true)
    expect(did).toEqual(['hide app', 'hide editor', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`, 'shutdown', 'exit'])
  })

  it('goes on before the grace ends once the one editor it waits for is gone, an editor gone before the quit starting none (EP-23.16)', async () => {
    const options = { announced: true, editors: 1 }
    const { run, did } = electronLike(options)
    run.editorGone()
    await settled()
    expect(did).toEqual([])
    run.start()
    await settled()
    expect(did).toEqual(['hide app', 'hide editor', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`])
    options.editors = 0
    run.editorGone()
    await settled()
    expect(did.slice(-2)).toEqual(['shutdown', 'exit'])
  })

  it('ends once the grace ran out with a save that never lands, and not before (EP-23.16)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { run, editor, did } = electronLike({ announced: true, wait: later })
    run.start()
    await vi.advanceTimersByTimeAsync(DRAFT_GRACE_CAP_MS - 1)
    expect(editor.hidden).toBe(true)
    expect(editor.closed).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(editor.closed).toBe(true)
    expect(did).toEqual(['hide app', 'hide editor', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`, 'shutdown', 'exit'])
  })

  it('goes on in its order with its grace when telling the windows fails, the failure told at the exit (EP-23.16)', async () => {
    const { run, editor, did, endGrace } = electronLike({ announced: true, announce: () => { throw new Error('no way') } })
    run.start()
    await settled()
    expect(did).toEqual(['hide app', 'hide editor', 'announce', `wait ${DRAFT_GRACE_CAP_MS}`])
    endGrace()
    await settled()
    expect(editor.closed).toBe(true)
    expect(did.slice(-2)).toEqual(['shutdown', 'exit Error: no way'])
  })

  it('waits until every open editor said its drafts are kept (EP-46.1)', async () => {
    const { run, did } = electronLike({ announced: true, editors: 2 })
    run.start()
    await settled()
    run.draftsKept(editorCaller)
    await settled()
    expect(did).not.toContain('shutdown')
    run.draftsKept(editorCaller)
    await settled()
    expect(did).toContain('exit')
  })

  it('counts no drafts-kept answer from before the quit started, so the grace still runs (EP-46.1)', async () => {
    const { run, did, endGrace } = electronLike({ announced: true })
    run.draftsKept(editorCaller)
    run.start()
    await settled()
    expect(did).not.toContain('shutdown')
    endGrace()
    await settled()
    expect(did).toContain('exit')
  })

  it('goes on at once with no editor open to keep drafts, the trusted window alone (EP-46.1)', async () => {
    const { run, did } = electronLike({ announced: true, editors: 0 })
    run.start()
    await settled()
    expect(did).toContain('exit')
  })

  it('refuses a drafts-kept answer from any caller but an editor window, so no plugin or other window ends the grace (EP-46.1)', async () => {
    const { run, did, endGrace } = electronLike({ announced: true })
    run.start()
    await settled()
    const others: Caller[] = [
      { kind: 'window', role: 'trusted', n: 1 },
      { kind: 'plugin', id: 'kanban', half: 'worker', incarnation: 1 },
    ]
    for (const caller of others) expect(() => run.draftsKept(caller)).toThrow(expect.objectContaining({ code: 'not-granted' }))
    await settled()
    expect(did).not.toContain('shutdown')
    endGrace()
    await settled()
    expect(did).toContain('exit')
  })

  it('lets a window main closes itself close with no quit', async () => {
    const { run, editor, did } = electronLike({ announced: true })
    run.close(editor)
    await settled()
    expect(editor.closed).toBe(true)
    expect(did).toEqual([])
  })
})

describe('the limits of a quit', () => {
  // A disk that stopped answering costs a quit the sum of these, so each but the shutdown's is a moment
  it('gives a marker\'s delete, the install leftovers, a flush and the lock two seconds each and the shutdown thirty', () => {
    expect(QUIT_DEADLINES).toEqual({ leave: 2000, shutdown: 30_000, leftovers: 2000, flush: 2000, release: 2000 })
  })

  it('gives a save five seconds, the windows a quarter of one on the screen and the native box its own 750 ms (EP-23.16)', () => {
    expect([DRAFT_GRACE_CAP_MS, HIDE_WITHIN_MS, BOX_GRACE_MS]).toEqual([5000, 250, 750])
  })
})

describe('a start that fails', () => {
  const told = (quitting: boolean) => {
    const said: string[] = []
    const boxes: string[][] = []
    tellStartFailed('disk full', { quitting: () => quitting, say: line => said.push(line), showBox: (...box) => boxes.push(box) })
    return { said, boxes }
  }

  it('says why on stderr and in the error box', () => {
    expect(told(false)).toEqual({ said: ['hetu could not start: disk full'], boxes: [['hetu could not start', 'disk full']] })
  })

  it('says why on stderr and opens no box once a quit started (EP-23.28)', () => {
    expect(told(true)).toEqual({ said: ['hetu could not start: disk full'], boxes: [] })
  })
})

describe('starting again after a failure', () => {
  it('starts again, and in a packaged build always', () => {
    expect(relaunches({ packaged: false, env: {} })).toBe(true)
    expect(relaunches({ packaged: true, env: { HETU_NO_RELAUNCH: '1' } })).toBe(true)
  })

  // The end-to-end tests start the next run themselves, so no hetu runs outside them
  it('exits without starting again in a run from the source with HETU_NO_RELAUNCH set to 1', () => {
    expect(relaunches({ packaged: false, env: { HETU_NO_RELAUNCH: '1' } })).toBe(false)
  })

  it('gives windows a grace of two seconds to keep a draft', () => {
    expect(QUIT_GRACE_MS).toBe(2000)
  })
})

describe('how a run ends', () => {
  const quitting = () => {
    const cleared: string[] = []
    return { cleared, pluginsManager: { cleanQuit: async (seen: boolean) => { cleared.push(seen ? 'cleared, seen' : 'cleared') } } }
  }

  it('clears the restart marker only on a clean Quit, which gives the windows their grace', async () => {
    const clean = quitting()
    const ending = new Ending()
    expect(ending.asked()).toBe(true)
    await ending.leave(clean.pluginsManager)
    expect(clean.cleared).toEqual(['cleared'])
  })

  it('keeps it after a failure with no grace and through Try again or Restart hetu', async () => {
    const failed = new Ending()
    failed.fail()
    const again = new Ending()
    again.relaunch()
    for (const ending of [failed, again]) {
      const kept = quitting()
      await ending.leave(kept.pluginsManager)
      expect(kept.cleared).toEqual([])
    }
    expect(failed.asked()).toBe(false)
    expect(again.asked()).toBe(true)
  })
})

// Main's handling of a failure ran only end to end, where hetu never starts itself again
describe('after a failure', () => {
  function parts(over: Partial<FailureParts> = {}) {
    const did: string[] = []
    const timers: { ms: number, run: () => void }[] = []
    const made: FailureParts = {
      quitting: () => false,
      announce: () => { did.push('announce') },
      quit: (code, again) => { did.push(`quit ${code} ${again}`) },
      ending: new Ending(),
      showTrusted: () => { did.push('trusted') },
      showBox: mode => {
        did.push(`box ${mode.control}`)
        return 'quit'
      },
      closeEditors: () => { did.push('close editors') },
      holdCloses: () => { did.push('hold') },
      anyEditorOpen: () => false,
      packaged: false,
      env: {},
      later: (run, ms) => { timers.push({ ms, run }) },
      ...over,
    }
    return { made, did, timers }
  }

  it('tells the windows hetu is quitting, then quits with exit code 1 and starts again after the grace', () => {
    const { made, did, timers } = parts()
    afterFailure({ action: 'relaunch', control: 'gate', reason: 'state-changed' }, made)
    // A human close in the grace is held, so the failure's exit code and start again stay
    expect(did).toEqual(['hold', 'announce'])
    // A quit after a failure keeps the restart marker
    expect(made.ending.asked()).toBe(false)
    expect(timers.map(timer => timer.ms)).toEqual([QUIT_GRACE_MS])
    timers[0].run()
    expect(did).toEqual(['hold', 'announce', 'quit 1 true'])
  })

  it('quits without starting again where HETU_NO_RELAUNCH says so', () => {
    const { made, did, timers } = parts({ env: { HETU_NO_RELAUNCH: '1' } })
    afterFailure({ action: 'relaunch', control: 'log', reason: 'log-failing' }, made)
    timers[0].run()
    expect(did.at(-1)).toBe('quit 1 false')
  })

  it('does nothing more once hetu is already quitting', () => {
    const { made, did, timers } = parts({ quitting: () => true })
    afterFailure({ action: 'relaunch', control: 'gate', reason: 'state-changed' }, made)
    expect([did, timers]).toEqual([[], []])
  })

  it('opens the trusted window and closes the editors in the stopped mode, and quits nothing', () => {
    const { made, did, timers } = parts()
    afterFailure({ action: 'stopped', mode: { control: 'log', why: 'failed', reason: 'log-failing', again: true }, box: false }, made)
    expect(did).toEqual(['trusted', 'close editors'])
    expect(timers).toEqual([])
  })

  it('leaves the editors to a quit already under way when hetu stops, which closes them once their drafts are kept (EP-13.151)', () => {
    const { made, did, timers } = parts({ quitting: () => true })
    afterFailure({ action: 'stopped', mode: { control: 'log', why: 'failed', reason: 'log-failing', again: true }, box: false }, made)
    expect(did).toEqual(['trusted'])
    expect(timers).toEqual([])
  })

  it('shows the native box with quit only when the plugins manager says so, then quits with exit code 1 and starts nothing again', () => {
    const { made, did, timers } = parts()
    afterFailure({ action: 'stopped', mode: { control: 'log', why: 'failed', reason: 'log-failing', again: true }, box: true }, made)
    expect(did).toEqual(['hold', 'close editors', 'box log', 'quit 1 false'])
    expect(timers).toEqual([])
  })

  it('gives an open editor the native box\'s own grace before the box closes it, holding a human close meanwhile', () => {
    const { made, did, timers } = parts({ anyEditorOpen: () => true })
    afterFailure({ action: 'stopped', mode: { control: 'log', why: 'failed', reason: 'log-failing', again: true }, box: true }, made)
    expect(did).toEqual(['hold', 'announce'])
    expect(timers.map(timer => timer.ms)).toEqual([BOX_GRACE_MS])
    timers[0].run()
    expect(did).toEqual(['hold', 'announce', 'close editors', 'box log', 'quit 1 false'])
  })

  it('joins a quit the human started in the box path\'s grace with exit code 1, showing no box', () => {
    let quitting = false
    const { made, did, timers } = parts({ anyEditorOpen: () => true, quitting: () => quitting })
    afterFailure({ action: 'stopped', mode: { control: 'log', why: 'failed', reason: 'log-failing', again: true }, box: true }, made)
    quitting = true
    timers[0].run()
    expect(did).toEqual(['hold', 'announce', 'quit 1 false'])
  })

  it('offers Try again in the box for a control that failed at start and starts hetu again once chosen', async () => {
    const failed = { control: 'gate', why: 'start-failed', reason: 'state-changed', again: false } as const
    const retried = parts({ showBox: () => 'retry' })
    afterFailure({ action: 'stopped', mode: failed, box: true }, retried.made)
    expect(retried.did).toEqual(['hold', 'close editors', 'quit 1 true'])
    // It keeps the restart marker
    const cleared: string[] = []
    await retried.made.ending.leave({ cleanQuit: async () => { cleared.push('cleared') } })
    expect(cleared).toEqual([])
    const left = parts({ showBox: () => 'retry', env: { HETU_NO_RELAUNCH: '1' } })
    afterFailure({ action: 'stopped', mode: failed, box: true }, left.made)
    expect(left.did).toEqual(['hold', 'close editors', 'quit 1 false'])
    expect(stoppedBox(failed)).toEqual({
      title: 'hetu stopped',
      message: 'hetu stopped: gate failed at start',
      detail: 'The security view is off, so hetu can’t start with gate switched off. Try again starts hetu again',
      buttons: ['Quit', 'Try again'],
    })
  })

  // What the quit then tells the plugins manager, which keeps the restart marker of a failure nobody saw
  it.each([
    ['a stop on the screen', { box: false }, false, true],
    ['a stop in the native box', { box: true }, false, true],
    ['a stop during a quit', { box: false }, true, false],
    ['a stop in the native box\'s place during a quit', { box: true }, true, false],
  ])('counts %s as seen only when hetu showed it (EP-13.157)', async (_name, { box }, quitting, expected) => {
    const { made } = parts({ quitting: () => quitting })
    afterFailure({ action: 'stopped', mode: { control: 'log', why: 'failed', reason: 'log-failing', again: true }, box }, made)
    const told: boolean[] = []
    await made.ending.leave({ cleanQuit: async seen => { told.push(seen) } })
    expect(told).toEqual([expected])
  })

  it('names the cause in the box\'s words', () => {
    expect(stoppedBox({ control: 'log', why: 'failed', reason: 'log-failing', again: false })).toEqual({
      title: 'hetu stopped',
      message: 'hetu stopped: the event log can’t write',
      detail: 'The security view is off, so the choices that would start hetu again can’t be made. Free space or fix the data folder’s permissions, then start hetu',
      buttons: ['Quit'],
    })
    expect(stoppedBox({ control: 'install', why: 'tampered', reason: null, again: false }).message).toBe('hetu stopped: its install list doesn’t check out')
  })
})
