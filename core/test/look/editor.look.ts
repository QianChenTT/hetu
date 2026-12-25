import { type ChildProcess, spawn } from 'node:child_process'
import type { Page } from 'playwright'
import { describe, it } from 'vitest'
import { repo, tick } from '../e2e/helpers.ts'
import { WINDOW_PAINTED } from '../waits.ts'
import { benchPage, closeBenchPages, hasPlugins } from './bench-page.ts'
import { atRest, lookWindow, REST_BOUND } from './look.ts'

// The editor window's bench in the shared look script (look.ts): its three inputs and nothing else. The bench serves the
// real page on HETU_EDITOR_BENCH_PORT (5178) and is started here when nothing answers there. It reads every state at three
// sizes, over 20 minutes, so it runs only where HETU_EDITOR_LOOK is set and never as part of another look run

const PORT = Number(process.env.HETU_EDITOR_BENCH_PORT ?? 5178)
const BASE = `http://127.0.0.1:${PORT}/`
// The longest the bench takes to start the state's plugins, draw their first and do its steps. A healthy state is done in a few
// seconds (its notes open in under a second, a plugin says ready in about one), so 60 s is far past it and only a start that never
// settles (a worker that never says ready, a view never drawn) reaches it, which is then the failure and not a wait to lengthen
const BENCH_BOUND = 60_000

const alive = () => fetch(`${BASE}editor.html`).then(answer => answer.ok, () => false)

let server: ChildProcess | null = null
let window: Promise<Page> | null = null

const editorWindow = () => (window ??= benchPage())

if (process.env.HETU_EDITOR_LOOK === undefined || !hasPlugins) describe.skip('the editor bench', () => it('runs with HETU_EDITOR_LOOK set and the hetu-plugins repo beside this one', () => {}))
else await lookWindow('the editor bench', {
  // The bench's own list of states, the links on its index, so a state added there is checked with no edit here
  states: async () => {
    if (!await alive()) {
      server = spawn(process.execPath, ['bench/editor/serve.ts', String(PORT)], { cwd: repo, stdio: 'ignore' })
      // A look for the server every half second, up to a minute
      for (let tries = 0; tries < 120 && !await alive(); tries++) await tick(500)
    }
    const index = await (await fetch(BASE)).text()
    return [...new Set([...index.matchAll(/\?state=([a-z0-9-]+)/g)].map(found => found[1]!))].map(name => ({
      name,
      open: async () => {
        const page = await editorWindow()
        await page.goto(`${BASE}editor.html?state=${name}`)
        // The empty stage shows for a moment before the first note opens, so it is waited for only where no note opens
        if (name === 'empty') await page.waitForFunction(() => document.querySelector('#empty:not([hidden])') !== null, undefined, { timeout: WINDOW_PAINTED })
        else await page.waitForFunction(() => document.querySelector('.cm-editor') !== null, undefined, { timeout: WINDOW_PAINTED })
        // The state finishes what it does as a person would (typing, a save, a change from outside) and its plugins start and draw
        // their first: the bench marks the end of both on window (bench/editor/frame.ts) and the page then rests, what they
        // changed drawn and still
        await page.waitForFunction(() => (window as unknown as { benchDone?: boolean }).benchDone === true, undefined, { timeout: BENCH_BOUND })
        const failed = await page.evaluate(() => (window as unknown as { benchError?: string }).benchError)
        if (failed !== undefined) throw new Error(`the editor bench, state ${name}: its start failed: ${failed}`)
        if (!await atRest(page)) console.warn(`the editor bench, state ${name}: not at rest ${REST_BOUND} ms after its steps ended`)
        // The bench's own link and its note of an unmodelled call are no part of the page
        await page.evaluate(() => {
          for (const element of document.querySelectorAll('body > a[href^="/?state="], body > div:not([id])')) element.remove()
        })
        return page
      },
    }))
  },
  // What a switch changes: the notes, the panes and the note's own row
  changing: '.editor, .hetu-surface, #note-bar',
  exceptions: [],
}, {
  sizes: [{ width: 1280, height: 800 }, { width: 900, height: 700 }, { width: 1600, height: 900 }],
  after: async () => {
    server?.kill()
    await closeBenchPages()
  },
})
