import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { build } from 'esbuild'
import { afterEach, describe, expect, it } from 'vitest'
import { StateStore } from '../../backend/boot/state.ts'
import { filesFor, workerManifest, writeApproved, writeFolder } from '../plugins-manager-fakes.ts'
import { APP_STARTED } from '../waits.ts'
import { cleanup, dataWith, electronPath, env, launch, logged, QUIET, records, sandboxArgs, temp, until, workersPage } from './helpers.ts'

// The request filter's one exception (runtime/worker-scripts.ts), asked by Chromium itself: each started worker's own
// data: script once, and no other data: load. Before Electron 45.4.1 the filter was never asked about these

afterEach(cleanup)

type Asked = { url: string, type: string, origin: string | null, frame: boolean, cancelled: boolean }

describe('the workers session with no prelude in a hostile script\'s way', () => {
  it('lets each start\'s own script through once and refuses all the script asks for meanwhile', async () => {
    const dir = await temp()
    await build({
      entryPoints: [path.join(import.meta.dirname, 'worker-script-app.ts')], outfile: path.join(dir, 'main.cjs'),
      bundle: true, platform: 'node', format: 'cjs', external: ['electron'], logLevel: 'silent',
    })
    await promisify(execFile)(electronPath, [...sandboxArgs, path.join(dir, 'main.cjs')], {
      env: env({ HETU_TEST_DIR: dir }), timeout: APP_STARTED,
    })
    const { outcomes, asked, electron, failed } = JSON.parse(await readFile(path.join(dir, 'result.json'), 'utf8')) as { outcomes: object, asked: Asked[], electron: string, failed?: string }
    expect(failed).toBeUndefined()
    console.log(`Electron ${electron}\n${asked.map(one => JSON.stringify(one)).join('\n')}`)
    expect(outcomes).toEqual({
      'a start main never made': 'refused',
      'the first start': 'ran',
      'a second start of the first': 'refused',
      'the first start again while the second waits': 'refused',
      'a nested worker of its own script': 'refused',
      'a nested worker of the plugin\'s whole script': 'refused',
      'an import of its own script': 'refused',
      'a fetch of data:': 'refused',
      'a fetch of the plugin\'s whole script': 'refused',
      'an import of the plugin\'s whole script': 'refused',
      'another script from the page': 'refused',
      'a script element of the page': 'refused',
      'the second start': 'ran',
      'a third start': 'refused',
      'a start main ended': 'refused',
    })
    // Every worker's script was the filter's to answer, the two starts let through. An import, a fetch and a script element
    // of data: never reach it, since Chromium answers those in the renderer, so the policy alone refuses them
    const byPage = (url: string, cancelled: boolean) => ({ url, type: 'script', origin: 'hetu://workers', frame: false, cancelled })
    const small = `data:text/javascript;base64,${Buffer.from('postMessage(1)').toString('base64')}`
    expect(asked.filter(one => !one.url.startsWith('hetu:'))).toEqual([
      byPage('whole', true), byPage('whole', false), byPage('whole', true), byPage('whole', true),
      { ...byPage(small, true), origin: 'null' }, { ...byPage('whole', true), origin: 'null' },
      byPage(small, true), byPage('whole', false), byPage('whole', true), byPage('whole', true),
    ])
  })
})

describe('a plugin\'s worker host page someone took over', () => {
  it('starts no second worker of the plugin\'s script and none of any other, while the plugin runs on', async () => {
    const dataDir = await dataWith({ held: QUIET })
    const app = await launch(dataDir)
    await until(() => logged(dataDir, 'plugin.started', { plugin: 'held' }))
    const page = await workersPage(app, 'held')
    await until(() => page.workers().length === 1)
    const whole = page.workers()[0]!.url()
    expect(whole).toMatch(/^data:text\/javascript;base64,/)
    const bare = `data:text/javascript;base64,${Buffer.from(QUIET).toString('base64')}`
    const outcomes = await page.evaluate(async urls => {
      const start = (url: string, options?: WorkerOptions) => new Promise<string>(done => {
        const made = new Worker(url, options)
        made.onmessage = () => done('ran')
        made.onerror = () => done('refused')
        // The plugin's own script says nothing until it has a port, so its answer to init says that it ran
        const channel = new MessageChannel()
        channel.port1.onmessage = () => done('ran')
        made.postMessage({ v: 1, kind: 'port' }, [channel.port2])
        channel.port1.postMessage(JSON.stringify({ v: 1, kind: 'init' }))
      })
      return [
        await start(urls.whole), await start(urls.whole, { type: 'module' }), await start(urls.bare),
        await start(`data:text/javascript;base64,${btoa('postMessage(1)')}`), await start('data:text/javascript,postMessage(1)'),
      ]
    }, { whole, bare })
    expect(outcomes).toEqual(Array(5).fill('refused'))
    expect(page.workers()).toHaveLength(1)
    expect(await logged(dataDir, 'plugin.crashed', { plugin: 'held' })).toBe(false)
  })
})

describe('two plugins, one\'s worker host page taken over', () => {
  // Says ready once told to, so the page is taken over and asking before the other plugin starts
  const HELD = QUIET.replace('if (message.kind === \'init\') send({ v: 1, kind: \'ready\' })', 'if (message.kind === \'init\') self.sayReady = () => send({ v: 1, kind: \'ready\' })')

  it('starts the other plugin while that page asks for its script all the time', async () => {
    expect(HELD).not.toBe(QUIET)
    const dataDir = await dataWith({ taken: HELD })
    const root = path.join(dataDir, 'plugins', 'other')
    await writeFolder(root, filesFor(workerManifest('other', { requires: ['taken'] }), { 'worker.js': QUIET }))
    await writeApproved(new StateStore(dataDir), 'other', root)
    const app = await launch(dataDir)
    const page = await workersPage(app, 'taken')
    await until(() => page.workers().length === 1)
    const worker = page.workers()[0]!
    // All of the other plugin's script that can be known before it starts: hetu's prelude and the plugin's public bytes
    const prelude = await readFile(path.join(import.meta.dirname, '../../frontend/workers/prelude.js'), 'utf8')
    const known = `${prelude}\n${QUIET}`
    await page.evaluate(url => {
      const counted = window as unknown as { refused: number }
      counted.refused = 0
      const ask = () => {
        new Worker(url).onerror = () => {
          counted.refused++
          ask()
        }
      }
      for (let i = 0; i < 4; i++) ask()
    }, `data:text/javascript;base64,${Buffer.from(known).toString('base64')}`)
    const refused = () => page.evaluate(() => (window as unknown as { refused: number }).refused)
    await until(async () => await refused() > 0)
    const before = await refused()
    await worker.evaluate(() => (self as unknown as { sayReady(): void }).sayReady())
    await until(async () => await logged(dataDir, 'plugin.started', { plugin: 'other' }) || await logged(dataDir, 'plugin.crashed', { plugin: 'other' }), APP_STARTED)
    const ended = (await records(dataDir)).filter(record => record.plugin === 'other' && record.event !== 'plugin.checked')
    expect(ended.map(record => [record.event, record.reason])).toEqual([['plugin.started', undefined]])
    expect(await refused()).toBeGreaterThan(before)
    // The page asked for the right text: the other plugin's own script is it behind one line of 16 random bytes
    const own = (await workersPage(app, 'other')).workers()[0]!.url()
    const text = Buffer.from(own.slice(own.indexOf(',') + 1), 'base64').toString('utf8')
    expect(text.slice(0, 35)).toMatch(/^\/\/[0-9a-f]{32}\n$/)
    expect(text.slice(35)).toBe(known)
  })
})
