import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { heard, ROUTES } from './input.ts'
import { drivenApp, drivenOut, isSerial, pluginsZip, profiles, repo, start, until, watchFrontmost } from './instance.ts'
import { logged } from './log.ts'
import { readBuildStamp, treeState } from './provenance.ts'
import { WINDOW_PAINTED } from '../waits.ts'

const sha256 = async (file: string) => createHash('sha256').update(await readFile(file)).digest('hex')

describe('a tier 0 instance', () => {
  it('opens Welcome and the trusted window twice on the driven build with the shipped plugins, never the active app, and records what happened', async context => {
    const front = watchFrontmost()
    await front.watching
    const instance = await start(context, { notes: { 'Welcome.md': '# Welcome\n\nStart here.\n' } })
    const pid = instance.app.process().pid
    const editor = await instance.editor()
    const explorer = () => editor.frames().find(frame => frame.url().includes('file-explorer.views'))
    await until(() => explorer() !== undefined, 'the explorer frame', WINDOW_PAINTED)
    const row = explorer()!.locator('[role=treeitem]', { hasText: 'Welcome' })
    await until(async () => await row.count() === 1, 'the Welcome row')
    await instance.click(row)
    await until(async () => (await editor.locator('#title').innerText()).startsWith('Welcome'), 'Welcome in the note bar')
    expect(await editor.locator('#editors > .editor:not([hidden]) .cm-content').innerText()).toContain('Start here.')

    // The trusted window opened, then focus() called on it by a second press, which is what brought hetu to the front
    // before the quiet launch
    const plugins = editor.getByRole('button', { name: 'Plugins and security' })
    await instance.click(plugins)
    await instance.trusted()
    await instance.app.evaluate(({ BrowserWindow }) => {
      const counted = globalThis as unknown as { focusCalls: number }
      counted.focusCalls = 0
      const focus = BrowserWindow.prototype.focus
      BrowserWindow.prototype.focus = function (this: InstanceType<typeof BrowserWindow>) {
        counted.focusCalls++
        return focus.call(this)
      }
    })
    await instance.click(plugins)
    await until(async () => await instance.app.evaluate(() => (globalThis as unknown as { focusCalls: number }).focusCalls) > 0, 'hetu to call focus() on the trusted window')
    // The OS brought hetu forward 1 to 2.5 s after that call when nothing kept it back, so the watch runs past it
    await new Promise(resolve => setTimeout(resolve, 3000))

    const record = await instance.quit()
    const seen = await front.stop()
    expect(record.exitCode).toBe(0)
    expect(record.quitMs).toBeGreaterThan(0)
    // The build is what was packed, and the tree it was packed from is the one here
    const stamp = await readBuildStamp(drivenOut())
    const tree = treeState(repo)
    expect(record.build).toEqual({ ...stamp, app: drivenApp() })
    expect(record.build.commit).toBe(tree.commit)
    expect(record.build.dirty).toBe(tree.dirty)
    expect(record.os).toEqual({ platform: process.platform, release: os.release(), arch: process.arch })
    expect(record.input).toEqual([ROUTES.mouse])
    expect(record.harness).toEqual([])
    expect(record.focus).toBe('emulated')
    expect(record.quiet).toEqual({ activation: process.platform === 'darwin' ? 'prohibited' : 'not set off macOS', mouse: 'ignored' })
    // The plugins: the zip's own facts, the one installed and the folders hetu held
    expect(record.plugins).toMatchObject({ zip: pluginsZip(), sha256: await sha256(pluginsZip()), sums: 'matches', commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(record.plugins.installed).toEqual({ route: 'approved', zip: pluginsZip(), sha256: record.plugins.sha256 })
    expect(record.plugins.folders).toEqual(record.plugins.ids)
    expect(record.plugins.folders).toContain('file-explorer')
    expect(record.plugins.folders).not.toContain('mcp')
    expect(record).toMatchObject({ profile: 'shipped', serial: false })
    if (process.platform === 'darwin') {
      expect(seen.samples).toBeGreaterThan(30)
      expect(seen.pids).not.toContain(pid)
    }
  })

  it('installs a profile\'s plugins through the trusted window\'s install flow and records the zip it installed', async context => {
    const instance = await start(context, { profile: { name: 'explorer', plugins: ['file-explorer'] }, route: 'install' })
    const editor = await instance.editor()
    await until(() => editor.frames().some(frame => frame.url().includes('file-explorer.views')), 'the installed explorer drawing', WINDOW_PAINTED)
    const profileZip = path.join(instance.folder, 'profile.zip')
    const installed = await sha256(profileZip)
    // Main heard each install press on the trusted window: Install from a zip, Install and the Confirm, some maybe
    // pressed again after main dropped them
    const pressed = await heard(instance.app, 0, { url: 'hetu://trusted/', kind: 'mouse' })
    expect(pressed.filter(input => input.type === 'mouseDown' && !input.prevented).length).toBeGreaterThanOrEqual(3)
    const record = await instance.quit()
    const onTrusted = record.presses.filter(each => each.url === 'hetu://trusted/')
    expect(onTrusted.length).toBeGreaterThanOrEqual(3)
    for (const each of onTrusted) expect(Math.abs(each.heard.x - each.intended.x) + Math.abs(each.heard.y - each.intended.y)).toBeLessThanOrEqual(2)
    expect(record).toMatchObject({ profile: 'explorer', serial: false, exitCode: 0, input: [ROUTES.mouse] })
    expect(record.plugins.installed).toEqual({ route: 'install', zip: profileZip, sha256: installed })
    expect(installed).not.toBe(record.plugins.sha256)
    expect(record.plugins.folders).toEqual(['file-explorer'])
    // Whether the startup window gave its own show differs from run to run, so either answer is recorded as it came
    expect([[], ['emitted show on the trusted window, which had none']]).toContainEqual(record.harness)
  })

  it.each(Array.from({ length: Number(process.env.PROBE_ROUNDS ?? 1) }, (_, i) => i))('kept probe %i', async round => {
    const run = await mkdtemp(path.join(os.tmpdir(), 'hetu-tier0-kept-'))
    try {
      const report = path.join(run, 'report.json')
      await promisify(execFile)(process.execPath, [path.join(repo, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', 'test/tier0/vitest.config.ts', '--reporter=json', `--outputFile=${report}`], {
        cwd: path.join(repo, 'core'), env: { ...process.env, HETU_TIER0_FIXTURES: '1', HETU_TIER0_RUN: run },
      }).catch(() => {
        // One fixture fails on purpose, so the run exits 1. The report says the rest
      })
      const states = (JSON.parse(await readFile(report, 'utf8')) as { testResults: { assertionResults: { title: string, status: string, failureMessages: string[] }[] }[] })
        .testResults.flatMap(file => file.assertionResults)
      process.stdout.write('\nPROBE messages ' + states.map(test => test.title + ': ' + test.failureMessages.join().slice(0, 160).replace(/\s+/g, ' ')).join(' | ') + '\n')
      expect(Object.fromEntries(states.map(test => [test.title, test.status]))).toEqual({ passes: 'passed', fails: 'failed', 'hangs at its quit': 'failed', 'waits for memory': 'skipped' })
      const folder = async (prefix: string) => {
        const name = (await readdir(run)).find(entry => entry.startsWith(`${prefix}-`))!
        return { name, files: (await readdir(path.join(run, name))).sort() }
      }
      expect((await folder('kept-pass')).files).toEqual(['record.json'])
      const failed = await folder('kept-fail')
      expect(failed.files).toEqual(['data', 'notes', 'record.json', 'trace.zip'])
      expect(JSON.parse(await readFile(path.join(run, failed.name, 'record.json'), 'utf8')).trace).toBe(path.join(run, failed.name, 'trace.zip'))
      const hung = await folder('kept-hung')
      expect(hung.files).toEqual(['data', 'notes', 'record.json', 'trace.zip'])
      expect(JSON.parse(await readFile(path.join(run, hung.name, 'record.json'), 'utf8'))).toMatchObject({ quitMs: null, exitCode: null })
      expect(states.find(test => test.title === 'hangs at its quit')!.failureMessages.join()).toContain('the quit took over 20 s and the app was killed')
      // Its main process is gone
      const pid = Number(await readFile(path.join(run, hung.name, 'data', 'main.pid'), 'utf8'))
      expect(pid).toBeGreaterThan(0)
      expect(() => process.kill(pid, 0)).toThrow('ESRCH')
      const low = await folder('memory')
      expect(low.files).toEqual(['skipped.json'])
      expect(JSON.parse(await readFile(path.join(run, low.name, 'skipped.json'), 'utf8')).reason).toMatch(/^skipped for memory: 0\.50 GB free/)
    } finally {
      const from = performance.now()
      const failures: string[] = []
      for (let tries = 0; tries < 400; tries++) {
        try {
          await rm(run, { recursive: true, force: true })
          break
        } catch (err) {
          const { code, syscall, path: at } = err as NodeJS.ErrnoException
          const line = `${code} ${syscall} ${path.relative(run, at ?? run)}`
          if (failures.at(-1)?.endsWith(line) !== true) failures.push(`${Math.round(performance.now() - from)} ms ${line}`)
          if (tries === 0 && process.platform === 'win32') {
            const { stdout } = await promisify(execFile)('tasklist', ['/fo', 'csv', '/nh'])
            failures.push('alive: ' + stdout.split(/\r?\n/).filter(line => /hetu|electron|crashpad/i.test(line)).map(line => line.split(',').slice(0, 2).join(' ')).join(' | '))
          }
          await new Promise(resolve => setTimeout(resolve, 10))
        }
      }
      process.stdout.write(`\nPROBE ${round} removed after ${Math.round(performance.now() - from)} ms, failures: ${failures.join('; ')}\n`)
    }
  })

  // Plugins written approved hold the class the classifier gives them, so the pass at start moves none and nothing
  // waits for a Confirm that a test's next press could answer
  it('starts the shipped plugins written approved with no request waiting', async context => {
    const instance = await start(context)
    const editor = await instance.editor()
    await until(() => editor.frames().some(frame => frame.url().includes('file-explorer.views')), 'the explorer drawing', WINDOW_PAINTED)
    // Quiet before a check that nothing was raised: the shipped plugins' first notices come within this time
    await new Promise(resolve => setTimeout(resolve, 1500))
    const requests = (await logged(instance.data)).filter(record => record.event === 'security.request')
    expect(requests, 'requests raised at an approved start').toEqual([])
    expect(await editor.locator('[data-hetu="notice"], button', { hasText: /moved up a class|New plugin found|asks to use|asks for access|asks to connect|(is|are) waiting/ }).count()).toBe(0)
    await instance.quit()
  })

  // The editor shows once the core modules are up while the plugins keep starting behind it (EP-46.1), their views laid
  // out and drawing nothing until each plugin started. A test starts from a started hetu, as it did when the editor came
  // last, so start returns once this launch's core.ready is logged, on a restart of the same data folder too
  it('returns from start once every plugin started, at a first start and at a restart of its data folder', async context => {
    const ready = async (data: string) => (await logged(data)).filter(record => record.event === 'core.ready').length
    const instance = await start(context, { seeded: true })
    expect(await ready(instance.data), 'core.ready at the first start').toBe(1)
    await instance.quit()
    const again = await start(context, { after: instance })
    expect(await ready(again.data), 'core.ready at the restart').toBe(2)
    await again.quit()
  })

  it('marks a profile holding mcp as one that runs alone', () => {
    expect(isSerial(profiles.door.plugins)).toBe(true)
    expect(isSerial(profiles.bare.plugins)).toBe(false)
  })
})
