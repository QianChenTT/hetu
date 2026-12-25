import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, onTestFinished } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Switches } from '../backend/boot/state.ts'
import { joinedCore, atClass4, editorWindow, type Reply } from './joined-core.ts'
import { CORE_ANSWER } from './waits.ts'

type Folder = { id: string, granted: Capability[] }

// A command exec runs: hetu's own node by its real path, writing what it is given
const node = process.execPath
const say = (text: string) => [node, '-e', `process.stdout.write(${JSON.stringify(text)})`]

// The joined core over a real boot with the gate, the luoshu, history and exec as they ship, the notes folder picked and
// folder plugins with entries in the state, each a fake worker whose calls go through the real router
async function joined(folders: Folder[], switches: Partial<Switches> = {}, picked?: string) {
  // The grant risk classifier off beside any switch given, so no item of a class 4 plugin asks at first use. The core
  // modules are the ones the core makes, started on the data folder as the plugins manager starts and closed at its
  // shutdown
  const { pluginsManager, router, runtime, dataDir, folder } = await joinedCore({
    switches: { ...switches, off: ['grant-risk-classifier', ...switches.off ?? []] },
    plugins: atClass4(Object.fromEntries(folders.map(({ id, granted }) => [id, granted]))),
    ready: true,
    ...(picked === undefined ? {} : { picked }),
  })
  const window = editorWindow(router).ask
  // A call from a folder plugin's worker, its reply within the deadline a command needs
  const plugin = async (id: string, action: string, args: unknown) => (await runtime.half(id).ask(action, args, CORE_ANSWER)) as Reply | null
  return { pluginsManager, router, dataDir, folder, window, plugin }
}

const exists = (file: string) => stat(file).then(() => true, () => false)

describe('exec through the joined core', () => {
  const listed = say('listed')
  const runner = { id: 'runner', granted: [{ type: 'exec', commands: [listed], env: [] }] as Capability[] }

  it('runs a listed command for the plugin that holds it and refuses one it doesn\'t list, gate on', async () => {
    const { plugin } = await joined([runner])
    expect((await plugin('runner', 'exec.run', { command: listed }))?.result).toEqual({ code: 0, signal: null, stdout: 'listed', stderr: '', truncated: false })
    expect((await plugin('runner', 'exec.run', { command: say('other') }))?.refusal?.code).toBe('not-granted')
  })

  // Decision 11: with the gate off exec's own check is what holds the list
  it('with the gate off still runs only the exact command listed, argument for argument', async () => {
    const { plugin, dataDir } = await joined([runner], { off: ['gate'] })
    const marker = path.join(path.dirname(dataDir), 'ran')
    const planted = [node, '-e', `require("fs").writeFileSync(${JSON.stringify(marker)}, "x")`]
    expect((await plugin('runner', 'exec.run', { command: listed }))?.result).toMatchObject({ code: 0, stdout: 'listed' })
    for (const command of [planted, [...listed, 'extra'], listed.slice(0, 2), [listed.join(' ')]]) {
      expect((await plugin('runner', 'exec.run', { command }))?.refusal?.code).toBe('not-granted')
    }
    expect(await exists(marker)).toBe(false)
  })

  it('with the gate off refuses a plugin that holds no exec item at all', async () => {
    const { plugin } = await joined([runner, { id: 'reader', granted: [{ type: 'luoshu.read', paths: ['**'] }] }], { off: ['gate'] })
    expect((await plugin('reader', 'exec.run', { command: listed }))?.refusal?.code).toBe('not-granted')
  })

  it('lifts the list for a plugin the human let run any command, gate on and off, and for no other plugin', async () => {
    const other = { id: 'other', granted: [{ type: 'exec', commands: [say('mine')], env: [] }] as Capability[] }
    for (const off of [[], ['gate']] as Switches['off'][]) {
      const { plugin } = await joined([runner, other], { off, execAnyCommand: ['runner'] })
      expect((await plugin('runner', 'exec.run', { command: say('unlisted') }))?.result, `gate off: ${off.length > 0}`).toMatchObject({ code: 0, stdout: 'unlisted' })
      expect((await plugin('other', 'exec.run', { command: say('unlisted') }))?.refusal?.code).toBe('not-granted')
    }
  })

  it('refuses the editor window, which holds no exec', async () => {
    const { window } = await joined([runner], { off: ['gate'] })
    expect((await window('exec.run', { command: listed })).refusal?.code).toBe('not-granted')
  })
})

describe('exec after another notes folder is picked', () => {
  it.each([['on', false], ['off', true]])('still refuses a file of the folder before, exec %s at the pick', async (_, off) => {
    const base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-picked-')))
    onTestFinished(() => rm(base, { recursive: true, force: true }))
    const [work, school] = [path.join(base, 'work'), path.join(base, 'school')]
    for (const folder of [work, school]) {
      await mkdir(folder)
      await writeFile(path.join(folder, 'x.js'), 'process.stdout.write("ran")')
    }
    const commands = [[node, path.join(work, 'x.js')], [node, path.join(school, 'x.js')]]
    const { pluginsManager, plugin } = await joined([{ id: 'runner', granted: [{ type: 'exec', commands, env: [] }] }], {}, work)
    const asked = async (command: string[]) => {
      const reply = await plugin('runner', 'exec.run', { command })
      return reply?.refusal?.code ?? (reply?.result as { stdout: string }).stdout
    }
    expect([await asked(commands[0]), await asked(commands[1])]).toEqual(['not-granted', 'ran'])
    if (off) await pluginsManager.apply({ kind: 'plugin.off', plugin: 'exec' })
    await pluginsManager.apply({ kind: 'luoshu.pick', folder: school })
    if (off) await pluginsManager.apply({ kind: 'plugin.on', plugin: 'exec' })
    expect([await asked(commands[0]), await asked(commands[1])]).toEqual(['not-granted', 'not-granted'])
  })
})

describe('history through the joined core', () => {
  const keeper = { id: 'keeper', granted: [{ type: 'history', access: 'commit', paths: ['**'] }] as Capability[] }
  const reader = { id: 'reader', granted: [{ type: 'history', access: 'read', paths: ['**'] }] as Capability[] }
  const narrow = { id: 'narrow', granted: [{ type: 'history', access: 'commit', paths: ['daily/**'] }] as Capability[] }

  it('commits for a plugin holding history commit, and the editor window reads the log and the note as it was', async () => {
    const { plugin, window, folder } = await joined([keeper])
    await writeFile(path.join(folder, 'a.md'), 'first')
    const made = (await plugin('keeper', 'history.commit', { paths: ['a.md'], message: 'Keep a' }))?.result as { commit: string }
    expect(made.commit).toMatch(/^[0-9a-f]{40}$/)
    await writeFile(path.join(folder, 'a.md'), 'second')
    const log = (await window('history.log', { path: 'a.md' })).result as { commits: { commit: string, message: string }[] }
    expect(log.commits.map(entry => [entry.commit, entry.message])).toEqual([[made.commit, 'Keep a']])
    expect((await window('history.read', { path: 'a.md', commit: made.commit })).result).toMatchObject({ text: 'first' })
  })

  it('refuses a commit to a plugin that holds only history read, and one outside the paths a commit item names', async () => {
    const { plugin, folder } = await joined([reader, narrow])
    await writeFile(path.join(folder, 'a.md'), 'text')
    expect((await plugin('reader', 'history.commit', { paths: ['a.md'], message: 'm' }))?.refusal?.code).toBe('not-granted')
    expect((await plugin('narrow', 'history.commit', { paths: ['a.md'], message: 'm' }))?.refusal?.code).toBe('not-granted')
    expect((await plugin('reader', 'history.log', { path: 'a.md' }))?.result).toEqual({ commits: [] })
  })

  it('refuses the editor window a commit, since it holds only history read', async () => {
    const { window, folder } = await joined([])
    await writeFile(path.join(folder, 'a.md'), 'text')
    expect((await window('history.commit', { paths: ['a.md'], message: 'm' })).refusal?.code).toBe('not-granted')
  })

  it('keeps its repo under the data folder and never writes into the notes folder', async () => {
    const { plugin, folder, dataDir } = await joined([keeper])
    await writeFile(path.join(folder, 'a.md'), 'text')
    expect((await plugin('keeper', 'history.commit', { paths: ['a.md'], message: 'm' }))?.result).toMatchObject({ commit: expect.any(String) })
    expect(await exists(path.join(folder, '.git'))).toBe(false)
    expect(await exists(path.join(dataDir, 'host', 'history'))).toBe(true)
    expect(await readFile(path.join(folder, 'a.md'), 'utf8')).toBe('text')
  })
})
