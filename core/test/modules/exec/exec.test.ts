import { mkdir, mkdtemp, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ExecResult } from '../../../api/actions.ts'
import type { Caller } from '../../../api/envelope.ts'
import type { Call, ExecGrant, ExecView } from '../../../api/policy-jobs.ts'
import { createExec, type Exec, type ExecOptions } from '../../../backend/providers/exec/exec.ts'
import { TEST_BODY } from '../../waits.ts'

const node = process.execPath
const onWindows = process.platform === 'win32'
const git: Caller = { kind: 'plugin', id: 'git', half: 'worker', incarnation: 1 }
const other: Caller = { kind: 'plugin', id: 'other', half: 'worker', incarnation: 1 }
const editor: Caller = { kind: 'window', role: 'editor', n: 0 }
const exists = (file: string) => stat(file).then(() => true, () => false)

let base: string
let notes: string
let dataDir: string
let installDir: string
let marker: string
let n = 0

beforeEach(async () => {
  base = await realpath(await mkdtemp(path.join(tmpdir(), 'hetu-exec-')))
  notes = path.join(base, 'notes')
  dataDir = path.join(base, 'data')
  installDir = path.join(base, 'install')
  marker = path.join(base, 'ran.txt')
  for (const dir of [notes, installDir, path.join(dataDir, 'storage', 'git'), path.join(base, 'outside')]) await mkdir(dir, { recursive: true })
  await writeFile(path.join(notes, 'a.md'), 'note a')
})

afterEach(async () => {
  await rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

// A command that runs node on a line of code, then more arguments
const js = (code: string, ...more: string[]) => [node, '-e', code, ...more]
const touch = js(`require('node:fs').writeFileSync(${JSON.stringify('MARKER')}, 'ran')`)
const marks = () => touch.map(arg => arg.replace('MARKER', marker.split(path.sep).join('/')))

function viewOf(plugins: Record<string, ExecGrant[]>, more: Partial<ExecView> = {}): ExecView {
  return { plugins: Object.assign(Object.create(null), plugins), any: [], opening: { folder: notes, dataDir, installDir }, picked: [Promise.resolve(notes)], ...more }
}

async function started(view: ExecView | null, options: ExecOptions = {}): Promise<Exec> {
  const exec = createExec(options)
  await exec.start(dataDir)
  if (view !== null) exec.role.stateChanged(view)
  return exec
}

const callOf = (command: unknown, caller: Caller = git, deadline = Date.now() + TEST_BODY, signal?: AbortSignal): Call =>
  ({ callId: `c${++n}`, caller, root: caller, action: 'exec.run', args: { command }, deadline, ...(signal !== undefined ? { signal } : {}) })

// prepare then perform, as the router makes a call, the command it judged laid over the prepared scope
async function run(exec: Exec, command: unknown, caller: Caller = git, deadline?: number, signal?: AbortSignal): Promise<ExecResult | { refused: unknown }> {
  const call = callOf(command, caller, deadline, signal)
  const prepared = await exec.provider.prepare(call)
  if (!('scope' in prepared)) return { refused: prepared }
  try {
    return await exec.provider.perform(call, { scope: { ...prepared.scope, command: command as string[] } }) as ExecResult
  } catch (err) {
    return { refused: err }
  }
}

const notGranted = { refused: { code: 'not-granted' } }

describe('before it can serve', () => {
  it('answers unavailable until it has started and holds a view of the grants', async () => {
    const exec = createExec()
    expect(await run(exec, marks())).toEqual({ refused: { code: 'unavailable' } })
    await exec.start(dataDir)
    expect(await run(exec, marks())).toEqual({ refused: { code: 'unavailable' } })
    exec.role.stateChanged(viewOf({ git: [{ commands: [marks()], env: [] }] }))
    expect(await run(exec, marks())).toMatchObject({ code: 0 })
    expect(await exists(marker)).toBe(true)
  })

  it('throws on a view it can\'t read, which marks exec failed', async () => {
    const exec = await started(null)
    for (const bad of [null, {}, { plugins: {}, any: 'git', opening: { folder: null, dataDir, installDir } }, { plugins: {}, any: [] },
      { plugins: { git: 'all' }, any: [], opening: { folder: null, dataDir, installDir } },
      { plugins: { git: [{ commands: [['a', 7]], env: [] }] }, any: [], opening: { folder: null, dataDir, installDir } },
      { plugins: {}, any: [], opening: { folder: 7, dataDir, installDir } }, { plugins: {}, any: [], opening: { folder: null, dataDir, installDir } },
      { plugins: {}, any: [], opening: { folder: null, dataDir, installDir }, picked: [notes] }]) {
      expect(() => exec.role.stateChanged(bad as never)).toThrow()
    }
  })
})

describe('the exact list', () => {
  it('runs a command the caller\'s grants list and answers how it ended with what it wrote', async () => {
    const command = js('process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3')
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    expect(await run(exec, command)).toEqual({ code: 3, signal: null, stdout: 'out', stderr: 'err', truncated: false })
  })

  it('refuses every command that isn\'t one of them argument for argument, and runs none of it', async () => {
    const listed = marks()
    const exec = await started(viewOf({ git: [{ commands: [listed], env: [] }] }))
    const [program, flag, code] = listed
    for (const command of [
      [program, flag, code, 'extra'], [program, flag], [program], [`${program} ${flag} ${code}`], [program, `${flag} ${code}`],
      [program, flag, `${code};`], [flag, program, code], [program, flag.toUpperCase(), code],
    ]) {
      expect(await run(exec, command)).toEqual(notGranted)
    }
    expect(await exists(marker)).toBe(false)
  })

  it('refuses a caller that holds no exec: another plugin, a window and a content frame', async () => {
    const exec = await started(viewOf({ git: [{ commands: [marks()], env: [] }], constructor: [] }))
    for (const caller of [other, editor, { kind: 'content', plugin: 'git', token: 'a'.repeat(32) }, { ...git, id: 'constructor' }, { ...git, id: '__proto__' }] as Caller[]) {
      expect(await run(exec, marks(), caller)).toEqual(notGranted)
    }
    expect(await exists(marker)).toBe(false)
  })

  it.each([[[]], ['git status'], [[node, 7]], [[node, '']], [undefined], [[7]]])('refuses %j as no command at all', async command => {
    const exec = await started(viewOf({ git: [{ commands: [marks()], env: [] }] }))
    expect(await run(exec, command)).toEqual({ refused: { code: 'invalid' } })
  })

  it('hands each argument to the program as it is, with no shell to read it', async () => {
    const args = ['& echo pwned', '$(whoami)', '%PATH%', 'a b', '"quoted"', '>out.txt']
    const command = js('process.stdout.write(JSON.stringify(process.argv.slice(1)))', ...args)
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    expect(JSON.parse((await run(exec, command) as ExecResult).stdout)).toEqual(args)
  })

  it('follows the newest view, so a grant taken away stops its command', async () => {
    const exec = await started(viewOf({ git: [{ commands: [marks()], env: [] }] }))
    exec.role.stateChanged(viewOf({}))
    expect(await run(exec, marks())).toEqual(notGranted)
    expect(await exists(marker)).toBe(false)
  })
})

describe('any command, the human\'s switch for one plugin', () => {
  it('lifts the list for a plugin that holds an exec item and gives nothing to one that holds none', async () => {
    const listed = js('process.exit(0)')
    const exec = await started(viewOf({ git: [{ commands: [listed], env: [] }] }, { any: ['git', 'other', 'nobody'] }))
    expect(await run(exec, marks())).toMatchObject({ code: 0 })
    expect(await exists(marker)).toBe(true)
    await rm(marker)
    expect(await run(exec, marks(), other)).toEqual(notGranted)
    expect(await run(exec, marks(), editor)).toEqual(notGranted)
    expect(await exists(marker)).toBe(false)
  })

  it('gives nothing to a plugin whose exec items list no command, should one reach the view', async () => {
    const exec = await started(viewOf({ git: [{ commands: [], env: [] }] }, { any: ['git'] }))
    expect(await run(exec, marks())).toEqual(notGranted)
    expect(await exists(marker)).toBe(false)
  })

  it('keeps the rest of the rules: the folders a command may run nothing from', async () => {
    await writeFile(path.join(notes, 'x.js'), '')
    const exec = await started(viewOf({ git: [{ commands: [js('0')], env: [] }] }, { any: ['git'] }))
    expect(await run(exec, [node, path.join(notes, 'x.js')])).toEqual(notGranted)
  })
})

describe('the environment', () => {
  const printEnv = js('process.stdout.write(JSON.stringify(process.env))')
  const seen = async (exec: Exec, command: string[]) => JSON.parse((await run(exec, command) as ExecResult).stdout) as Record<string, string>
  const ambient = { ...process.env, HETU_A: 'a', HETU_B: 'b', HETU_SECRET: 'secret', NODE_OPTIONS: '--no-warnings', GIT_CONFIG_COUNT: '0' }

  it('starts empty and holds only the variables the command\'s item names, with hetu\'s own values', async () => {
    const exec = await started(viewOf({ git: [{ commands: [printEnv], env: ['HETU_A', 'HETU_UNSET'] }] }), { ambient })
    const env = await seen(exec, printEnv)
    expect(env.HETU_A).toBe('a')
    for (const name of ['HETU_B', 'HETU_SECRET', 'HETU_UNSET', 'NODE_OPTIONS', 'GIT_CONFIG_COUNT', 'HOME', 'APPDATA']) expect(env[name]).toBeUndefined()
    if (!onWindows) expect(Object.keys(env).filter(name => name !== '__CF_USER_TEXT_ENCODING')).toEqual(['HETU_A'])
  })

  it('takes a command\'s variables from the items that list it, and from all the caller\'s items once the list is lifted', async () => {
    const second = js('process.stdout.write(JSON.stringify(process.env))', 'second')
    const unlisted = js('process.stdout.write(JSON.stringify(process.env))', 'unlisted')
    const grants = { git: [{ commands: [printEnv], env: ['HETU_A'] }, { commands: [second, printEnv], env: ['HETU_B'] }] }
    const exec = await started(viewOf(grants), { ambient })
    expect(await seen(exec, printEnv)).toMatchObject({ HETU_A: 'a', HETU_B: 'b' })
    const only = await seen(exec, second)
    expect([only.HETU_A, only.HETU_B]).toEqual([undefined, 'b'])
    const lifted = await started(viewOf(grants, { any: ['git'] }), { ambient })
    expect(await seen(lifted, unlisted)).toMatchObject({ HETU_A: 'a', HETU_B: 'b' })
  })

  it('refuses a command whose item names a variable that loads code, should one ever reach the grants', async () => {
    const exec = await started(viewOf({ git: [{ commands: [marks()], env: ['HETU_A', 'NODE_OPTIONS'] }] }), { ambient })
    expect(await run(exec, marks())).toEqual(notGranted)
    const family = await started(viewOf({ git: [{ commands: [marks()], env: ['git_config_count'] }] }), { ambient })
    expect(await run(family, marks())).toEqual(notGranted)
    expect(await exists(marker)).toBe(false)
  })

  it('gives the program no input: its stdin is closed from the start', async () => {
    const command = js('let all = ""; process.stdin.on("data", piece => { all += piece }).on("end", () => process.stdout.write(`[${all}]`))')
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    expect(await run(exec, command)).toMatchObject({ code: 0, stdout: '[]' })
  })
})

describe('where a command runs', () => {
  const where = js('process.stdout.write(process.cwd())')
  const leave = js('require("node:fs").writeFileSync("left.js", "x"); process.stdout.write(process.cwd())')
  const look = js('process.stdout.write(JSON.stringify(require("node:fs").readdirSync(".")))')

  it('in a new empty folder of exec\'s own each time, removed when the command ends', async () => {
    const exec = await started(viewOf({ git: [{ commands: [where, leave, look], env: [] }] }))
    const first = await realpath(path.dirname((await run(exec, where) as ExecResult).stdout))
    const left = (await run(exec, leave) as ExecResult).stdout
    expect(first).toBe(path.join(dataDir, 'host', 'exec'))
    expect(await exists(left)).toBe(false)
    // What one command left is not there for the next
    expect((await run(exec, look) as ExecResult).stdout).toBe('[]')
    expect((await readdir(path.join(dataDir, 'host', 'exec'))).filter(name => name.startsWith('run-'))).toEqual([])
  })

  it('removes the folders a crash left, at start', async () => {
    const stale = path.join(dataDir, 'host', 'exec', 'run-0123456789abcdef')
    await mkdir(stale, { recursive: true })
    await writeFile(path.join(stale, 'left.js'), 'x')
    await started(viewOf({}))
    expect(await exists(stale)).toBe(false)
  })
})

describe('write-then-run: no file from the notes folder or hetu\'s data as a program or an argument', () => {
  const stored = () => path.join(dataDir, 'storage', 'git', 'x.js')
  const noted = () => path.join(notes, 'x.js')

  async function refuses(make: () => string[] | Promise<string[]>): Promise<void> {
    await writeFile(noted(), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)
    await writeFile(stored(), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)
    const command = await make()
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    expect(await run(exec, command)).toEqual(notGranted)
    expect(await exists(marker)).toBe(false)
  }

  it('refuses a script in the notes folder', () => refuses(() => [node, noted()]))
  it('refuses a script in the caller\'s own storage', () => refuses(() => [node, stored()]))
  it('refuses a path after an equals sign', () => refuses(() => [node, `--require=${noted()}`, '-e', '0']))
  it('refuses a path written with the other slash', () => refuses(() => [node, noted().split(path.sep).join('/')]))
  it('refuses a file URL', () => refuses(() => [node, pathToFileURL(noted()).href]))
  it('refuses a relative path that climbs out of the working folder into the data folder', () =>
    refuses(() => [node, path.join('..', '..', '..', 'storage', 'git', 'x.js')]))
  it('refuses a path that reaches the notes through a link from outside', () => refuses(async () => {
    await symlink(notes, path.join(base, 'outside', 'link'), 'junction')
    return [node, path.join(base, 'outside', 'link', 'x.js')]
  }))
  it('refuses a file that isn\'t there yet under one of those folders', () => refuses(() => [node, '-e', '0', path.join(notes, 'new', 'out.js')]))
  it.runIf(onWindows)('refuses a path in another case, which Windows opens all the same', () => refuses(() => [node, noted().toUpperCase()]))

  // Windows drops dots and spaces at the end of each name in a path, so notes.\x.js opens notes\x.js
  it.runIf(onWindows)('refuses a folder name with a trailing dot or space, which Windows opens without it', async () => {
    await refuses(() => [node, `${notes}.\\x.js`])
    await refuses(() => [node, `${notes} \\x.js`])
    await refuses(() => [node, `${notes}. .\\x.js`])
    await refuses(() => [node, path.join('..', '..', '..', 'storage.', 'git', 'x.js')])
  })

  it('refuses a relative path into the data folder that names nothing yet when the call is prepared', async () => {
    const late = path.join(dataDir, 'storage', 'git', 'late.js')
    const command = [node, path.join('..', '..', '..', 'storage', 'git', 'late.js')]
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    const call = callOf(command)
    const prepared = await exec.provider.prepare(call)
    await writeFile(late, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)
    if ('scope' in prepared) await exec.provider.perform(call, { scope: { ...prepared.scope, command } }).catch(() => {})
    expect(prepared).toEqual({ code: 'not-granted' })
    expect(await exists(marker)).toBe(false)
  })

  // A share can lead back to this machine's own disks, \\localhost\C$ among them, and exec can't tell where one leads
  it.runIf(onWindows)('refuses a path through a share, the loopback admin share included, as an argument or a file URL', async () => {
    const share = (file: string) => `\\\\localhost\\${file[0]}$${file.slice(2)}`
    await refuses(() => [node, share(noted())])
    await refuses(() => [node, share(noted()).split('\\').join('/')])
    // A file URL drops localhost as its host, so the share is named by its address
    await refuses(() => [node, '--import', `file://127.0.0.1/${noted()[0]}$${noted().slice(2).split('\\').join('/')}`])
    await refuses(() => [node, '-e', '0', '\\\\server\\share\\x.js'])
  })

  it('refuses a file URL with space or control characters before it, which a URL parser drops', async () => {
    await refuses(() => [node, '--import', ` ${pathToFileURL(noted()).href}`])
    await refuses(() => [node, '--import', `\t\n${pathToFileURL(noted()).href}`])
  })

  // What exec can't read it can't judge, so a file URL that won't parse or decode is refused (D-640)
  it('refuses a file URL it cannot parse or decode', async () => {
    await refuses(() => [node, '-e', '0', 'file://['])
    await refuses(() => [node, '-e', '0', 'file:///%E0%A4%A'])
    await refuses(() => [node, '-e', '0', '--x=file:///%E0%A4%A'])
  })

  // A program reads a file URL's path decoded, so an encoded colon after the drive letter still opens the note. node
  // takes a file URL with --import
  const encoded = (colon: string) => `file:///${noted()[0]}${colon}${noted().slice(2).split('\\').join('/')}`
  it.runIf(onWindows)('refuses a file URL with the drive letter\'s colon encoded', () => refuses(() => [node, '--import', encoded('%3A'), '-e', '0']))
  it.runIf(onWindows)('refuses one with the colon encoded in lower case', () => refuses(() => [node, '--import', encoded('%3a'), '-e', '0']))
  it.runIf(onWindows)('refuses one with the colon encoded after an equals sign', () => refuses(() => [node, `--import=${encoded('%3A')}`, '-e', '0']))

  it.runIf(onWindows)('runs a script by a file URL with an encoded colon from anywhere else, read as its real path', async () => {
    const script = path.join(base, 'outside', 'ok.js')
    await writeFile(script, 'process.stdout.write("ran")')
    const command = [node, '--import', `file:///${script[0]}%3A${script.slice(2).split('\\').join('/')}`, '-e', '0']
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    expect(await run(exec, command)).toMatchObject({ code: 0, stdout: 'ran' })
  })

  it('refuses a file URL that climbs into the notes folder by encoded dots', () =>
    refuses(() => [node, pathToFileURL(path.join(base, 'outside', 'x.js')).href.replace(/outside\/x\.js$/, 'outside/%2e%2e/notes/x.js')]))

  it.runIf(onWindows)('refuses the other ways a file URL can name a note on Windows', async () => {
    const slashed = () => noted().split('\\').join('/')
    await refuses(() => [node, pathToFileURL(path.join(base, 'outside', 'x.js')).href.replace(/outside\/x\.js$/, 'outside/..%5Cnotes/x.js')])
    await refuses(() => [node, `file:${slashed()}`])
    await refuses(() => [node, `FILE://localhost/${slashed()}`])
    await refuses(() => [node, '-e', '0', 'file:////server/share/x.js'])
  })

  it('refuses a program that lies in the notes folder, by its path or found by its name', async () => {
    const planted = path.join(notes, 'bin')
    await mkdir(planted)
    const tool = path.join(planted, onWindows ? 'tool.exe' : 'tool')
    await writeFile(tool, '', { mode: 0o755 })
    const exec = await started(viewOf({ git: [{ commands: [[tool], ['tool']], env: [] }] }), { path: planted })
    expect(await run(exec, [tool])).toEqual(notGranted)
    expect(await run(exec, ['tool'])).toEqual(notGranted)
  })

  it('finds a program by its bare name on hetu\'s path, past one planted in the notes folder', async () => {
    const planted = path.join(notes, 'bin')
    await mkdir(planted)
    // Running this would fail: an empty file under node's name
    await writeFile(path.join(planted, path.basename(node)), '', { mode: 0o755 })
    const command = [path.basename(node, '.exe'), '-e', 'process.stdout.write(process.execPath)']
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }), { path: [planted, path.dirname(node)].join(path.delimiter) })
    const ran = await run(exec, command) as ExecResult
    expect(ran.code).toBe(0)
    expect(await realpath(ran.stdout)).toBe(await realpath(node))
  })

  it('runs a script from anywhere else, and takes a plain word that happens to name a note as a word', async () => {
    const script = path.join(base, 'outside', 'ok.js')
    await writeFile(script, 'process.stdout.write(process.argv[2])')
    const command = [node, script, 'a.md']
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    expect(await run(exec, command)).toMatchObject({ code: 0, stdout: 'a.md' })
  })

  it('with no notes folder picked still keeps hetu\'s data out', async () => {
    await writeFile(stored(), '')
    await writeFile(noted(), 'process.stdout.write("ran")')
    const commands = [[node, stored()], [node, noted()]]
    const exec = await started(viewOf({ git: [{ commands, env: [] }] }, { opening: { folder: null, dataDir, installDir }, picked: [] }))
    expect(await run(exec, commands[0])).toEqual(notGranted)
    expect(await run(exec, commands[1])).toMatchObject({ stdout: 'ran' })
  })
})

describe('the folders picked in the run', () => {
  let school: string
  // What the plugins manager hands once school is picked over notes
  const after = (commands: string[][]) => viewOf({ git: [{ commands, env: [] }] }, {
    opening: { folder: school, dataDir, installDir }, picked: [notes, notes, school].map(folder => Promise.resolve(folder)),
  })
  const before = (commands: string[][]) => viewOf({ git: [{ commands, env: [] }] })

  beforeEach(async () => {
    school = path.join(base, 'school')
    await mkdir(school)
    for (const folder of [notes, school]) await writeFile(path.join(folder, 'x.js'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran')`)
  })

  it('refuses a file of a folder picked earlier as one of the folder picked now', async () => {
    const commands = [[node, path.join(notes, 'x.js')], [node, path.join(school, 'x.js')]]
    const exec = await started(after(commands))
    for (const command of commands) expect(await run(exec, command)).toEqual(notGranted)
    expect(await exists(marker)).toBe(false)
  })

  it('refuses a folder\'s real path as it was when picked, though the link picked leads elsewhere now', async () => {
    const link = path.join(base, 'link')
    const real = path.join(base, 'real')
    await mkdir(real)
    await writeFile(path.join(real, 'x.js'), '')
    await symlink(school, link, 'junction')
    const command = [node, path.join(real, 'x.js')]
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }, {
      opening: { folder: link, dataDir, installDir }, picked: [Promise.resolve(real)],
    }))
    expect(await run(exec, command)).toEqual(notGranted)
  })

  it('refuses a command checked before a pick and run after it, which could be code of the folder picked', async () => {
    const command = [node, path.join(school, 'x.js')]
    const exec = await started(before([command]))
    const call = callOf(command)
    expect(await exec.provider.prepare(call)).toEqual({ scope: {} })
    exec.role.stateChanged(after([command]))
    await expect(exec.provider.perform(call, { scope: { command } })).rejects.toEqual({ code: 'unavailable' })
    expect(await exists(marker)).toBe(false)
  })

  it('refuses it when the pick lands while its working folder is made, and leaves no working folder', async () => {
    const command = [node, path.join(school, 'x.js')]
    const exec = await started(before([command]))
    const call = callOf(command)
    await exec.provider.prepare(call)
    const running = exec.provider.perform(call, { scope: { command } })
    exec.role.stateChanged(after([command]))
    await expect(running).rejects.toEqual({ code: 'unavailable' })
    expect(await exists(marker)).toBe(false)
    expect((await readdir(path.join(dataDir, 'host', 'exec'))).filter(name => name.startsWith('run-'))).toEqual([])
  })

  it('runs a command checked before a change that picks no folder', async () => {
    const exec = await started(before([marks()]))
    const call = callOf(marks())
    await exec.provider.prepare(call)
    exec.role.stateChanged(before([marks()]))
    expect(await exec.provider.perform(call, { scope: { command: marks() } })).toMatchObject({ code: 0 })
  })
})

describe('the limits on a run', () => {
  it('keeps output up to the cap and says more was dropped', async () => {
    const command = js('process.stdout.write("x".repeat(5000)); process.stderr.write("y".repeat(5000))')
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }), { outputBytes: 100 })
    const ran = await run(exec, command) as ExecResult
    expect([ran.stdout.length, ran.stderr.length, ran.truncated, ran.code]).toEqual([100, 100, true, 0])
  })

  it('ends a command at the call\'s deadline and answers timeout', async () => {
    const command = js('setInterval(() => {}, 1000)')
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    const began = Date.now()
    expect(await run(exec, command, git, Date.now() + 400)).toEqual({ refused: { code: 'timeout' } }) // a deadline that must pass while the command runs, so it is short on purpose
    expect(Date.now() - began).toBeLessThan(5000)
    expect((await readdir(path.join(dataDir, 'host', 'exec'))).filter(name => name.startsWith('run-'))).toEqual([])
  })

  // The child holds the command's output open for four seconds, from a folder of its own so the run folder can go
  it('answers at the deadline and frees the caller\'s room though the command left a child holding its output', async () => {
    const command = js(`require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true, cwd: require('node:os').tmpdir() }).unref(); setInterval(() => {}, 1000)`)
    const quick = js('process.exit(0)')
    const exec = await started(viewOf({ git: [{ commands: [command, quick], env: [] }] }), { running: 1 })
    const began = Date.now()
    expect(await run(exec, command, git, Date.now() + 400)).toEqual({ refused: { code: 'timeout' } }) // a deadline that must pass while the command runs, so it is short on purpose
    expect(Date.now() - began).toBeLessThan(2500)
    expect(await run(exec, quick)).toMatchObject({ code: 0 })
  })

  it('runs so many commands at once for one caller and answers throttled past that, per caller', async () => {
    const slow = js('setTimeout(() => {}, 600)')
    const exec = await started(viewOf({ git: [{ commands: [slow], env: [] }], other: [{ commands: [slow], env: [] }] }), { running: 2 })
    const results = await Promise.all([run(exec, slow), run(exec, slow), run(exec, slow), run(exec, slow, other)])
    const codes = results.map(result => ('refused' in result ? (result.refused as { code: string }).code : result.code))
    // Which of the three reaches the count third depends on how long each prepare takes
    expect(codes.slice(0, 3).sort()).toEqual([0, 0, 'throttled'])
    expect(codes[3]).toBe(0)
    expect(await run(exec, slow)).toMatchObject({ code: 0 })
  })

  it("kills the command when its call's signal aborts and answers stale, the module serving on", async () => {
    const command = js('setInterval(() => {}, 1000)')
    const quick = js('process.exit(0)')
    const exec = await started(viewOf({ git: [{ commands: [command, quick], env: [] }] }))
    const ended = new AbortController()
    const began = Date.now()
    const running = run(exec, command, git, undefined, ended.signal)
    await new Promise(resolve => setTimeout(resolve, 300)) // no event says the command's process is up, so it gets time to start before the abort
    ended.abort('stale')
    expect(await running).toEqual({ refused: { code: 'stale' } })
    expect(Date.now() - began).toBeLessThan(5000)
    expect(await run(exec, quick)).toMatchObject({ code: 0 })
  })

  it('ends what is running when it closes and serves nothing more', async () => {
    const command = js('setInterval(() => {}, 1000)')
    const exec = await started(viewOf({ git: [{ commands: [command], env: [] }] }))
    const running = run(exec, command)
    await new Promise(resolve => setTimeout(resolve, 300)) // no event says the command's process is up, so it gets time to start before the close
    exec.close()
    const ended = await running
    expect('refused' in ended || ended.code !== 0).toBe(true)
    expect(await run(exec, command)).toEqual({ refused: { code: 'unavailable' } })
  })

  it('fails a call whose prepared command isn\'t the one it was prepared with', async () => {
    const exec = await started(viewOf({ git: [{ commands: [marks()], env: [] }] }))
    const call = callOf(marks())
    const prepared = await exec.provider.prepare(call)
    await expect(exec.provider.perform(call, { scope: { ...(prepared as { scope: object }).scope, command: [node, '-e', '1'] } })).rejects.toMatchObject({ code: 'failed' })
    expect(await exists(marker)).toBe(false)
  })
})
