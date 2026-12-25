import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { commandKey, envNameProblem, EXEC_OUTPUT_BYTES, EXEC_RUNNING } from '../../../api/exec.ts'
import type { Call, ExecRole, ExecView, Opening, Prepared, Provider, ProviderRefusal } from '../../../api/policy-jobs.ts'
import { asOpened, baseEnv, findProgram, inside, resolvedDeep, runClean, throughShare, withDeclared } from '../../../lib/clean-env.ts'

export type ExecOptions = {
  // The path programs are looked up on and the environment variables are passed through from, hetu's own but in tests
  path?: string
  ambient?: Readonly<Record<string, string | undefined>>
  // What is kept of stdout and of stderr and how many commands one caller runs at once, core/api's but in tests
  outputBytes?: number
  running?: number
  // How long a look at the disk may take, LOOK_MS but in tests
  lookMs?: number
}

export type Exec = {
  provider: Provider
  role: ExecRole
  // Makes exec's own folder under the data folder and clears what a crash left there
  start(dataDir: string): Promise<void>
  // Ends what is running and serves nothing more, for the plugin's stop
  close(): void
}

const refused = (code: ProviderRefusal['code'], reason?: ProviderRefusal['reason']): ProviderRefusal => (reason === undefined ? { code } : { code, reason })

// One plugin's exec items as exec matches them: each command's key with the variables its items name, and every
// variable the plugin's items name, for a command past the list
type Held = { commands: Map<string, string[]>, env: string[] }
type View = { plugins: Map<string, Held>, any: Set<string>, opening: Opening, runFolders: ExecView['runFolders'] }
// What prepare settled for a call: the command it judged, the program's real path, the variables it gets and the notes
// folders of the view it was judged on
type Ready = { key: string, program: string, env: readonly string[], runFolders: ExecView['runFolders'] }

const sameFolders = (a: ExecView['runFolders'], b: ExecView['runFolders']) => a.length === b.length && a.every((folder, at) => folder === b[at])
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')

// The view the plugins manager hands over, checked and indexed once. A throw marks exec failed, so a view it can't read leaves
// it refusing
function indexed(view: ExecView): View {
  if (typeof view !== 'object' || view === null) throw new Error('a view exec can\'t read')
  const { plugins, any, opening, runFolders } = view
  if (typeof plugins !== 'object' || plugins === null || !strings(any)) throw new Error('a view with no plugins or no list of any-command plugins')
  if (typeof opening !== 'object' || opening === null || typeof opening.dataDir !== 'string' || typeof opening.installDir !== 'string'
    || (opening.folder !== null && typeof opening.folder !== 'string')) throw new Error('a view with no folders')
  if (!Array.isArray(runFolders) || !runFolders.every(folder => folder === null || typeof folder === 'string')) throw new Error('a view with no list of the run\'s folders')
  const held = new Map<string, Held>()
  for (const [id, items] of Object.entries(plugins)) {
    if (!Array.isArray(items)) throw new Error('a plugin with no items')
    const commands = new Map<string, string[]>()
    const all = new Set<string>()
    for (const item of items) {
      if (typeof item !== 'object' || item === null || !Array.isArray(item.commands) || !strings(item.env)) throw new Error('an item exec can\'t read')
      for (const command of item.commands) {
        if (!strings(command) || command.length === 0) throw new Error('a command that is no argument array')
        const key = commandKey(command)
        commands.set(key, [...new Set([...(commands.get(key) ?? []), ...item.env])])
      }
      for (const name of item.env) all.add(name)
    }
    // A plugin whose items list no command holds nothing to run or to lift
    if (commands.size > 0) held.set(id, { commands, env: [...all] })
  }
  return { plugins: held, any: new Set(any), opening: { folder: opening.folder, dataDir: opening.dataDir, installDir: opening.installDir }, runFolders }
}

// What an argument could name as a file: the argument itself, what follows an equals sign in it and a file URL's path
// as node reads it, decoded before the slash ahead of a drive letter is dropped. A URL parser drops spaces and control
// characters before a URL, so they don't hide one. A file URL naming a host is a share on Windows. null for a file URL
// that won't parse, decode or turn into a path, which can't be judged (D-640)
function namedBy(arg: string): string[] | null {
  const found = [arg]
  const equals = arg.indexOf('=')
  if (equals !== -1 && equals < arg.length - 1) found.push(arg.slice(equals + 1))
  for (const text of [...found]) {
    if (!/^[\x00-\x20]*file:/i.test(text)) continue
    try {
      found.push(fileURLToPath(new URL(text)))
    } catch {
      return null
    }
  }
  return found
}

// Whether an argument names a file in one of the folders given by their real paths, read the way Windows opens it. An
// absolute path counts where it is written, with no look at the disk, and wherever it leads, by the real path of as
// much of it as exists. A relative one names a file in the working folder, which is new and empty, unless it climbs out
// of it, and then it counts as an absolute one does, whether or not the file is there yet, since a plugin can write it
// between prepare and the run. A path through a share and a file URL that won't parse or decode always count
async function reaches(arg: string, roots: readonly string[], cwd: string): Promise<boolean> {
  const names = namedBy(arg)
  if (names === null) return true
  for (const named of names) {
    if (named === '' || named.includes('\0')) continue
    if (throughShare(named)) return true
    // A name of dots and spaces alone other than . and .. could climb any number of folders on some Windows paths
    if (process.platform === 'win32' && named.split(/[\\/]/).some(part => /^[. ]+$/.test(part) && part !== '.' && part !== '..')) return true
    const text = asOpened(named)
    const written = path.isAbsolute(text) ? path.resolve(text) : path.resolve(cwd, text)
    if (!path.isAbsolute(text) && inside(cwd, written)) continue
    // A folder left can be on a drive that no longer answers, so a path in it is refused before the disk is asked
    if (roots.some(root => inside(root, written))) return true
    const target = await resolvedDeep(written)
    if (roots.some(root => inside(root, target))) return true
  }
  return false
}

// How long a command waits for a look at the disk. A look past it is on a drive that stopped answering, or as good as
const LOOK_MS = 5_000

// What the work gives, or null once ms went by. The work itself can't be ended
async function inTime<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), ms)
  })
  try {
    return await Promise.race([work, late])
  } finally {
    clearTimeout(timer)
  }
}

// The looks at the disk a command's check needs, each answering null once it took ms. A look that never ends keeps one
// of Node's few file threads, which all of main's file work shares, so none is begun beside one that still runs: the
// folder open now has one look at a time, shared by who asks meanwhile, and the programs and arguments are looked at
// one command after another. The two apart, so a folder that stopped answering holds up no command once it is left
function createLooks(ms: number) {
  const folders = new Map<string, Promise<string>>()
  let last: Promise<unknown> = Promise.resolve()
  return {
    folder(folder: string): Promise<string | null> {
      const look = folders.get(folder) ?? resolvedDeep(folder).finally(() => folders.delete(folder))
      folders.set(folder, look)
      return inTime(look, ms)
    },
    async inTurn<T>(work: () => Promise<T>): Promise<T | null> {
      let over = false
      // One whose caller gave up before its turn never begins
      const turn = last.then(() => (over ? null : work()))
      // A look that throws ends its turn like any other, its error goes to its own caller
      last = turn.catch(() => {})
      const answer = await inTime(turn, ms)
      over = true
      return answer
    },
  }
}

// exec.run for a plugin that holds an exec item. The gate judges the command when it is on. This check is exec's own
// and holds with the gate off: the caller's whole argument array has to be one its grants list, unless the human let
// that plugin run any command. A program runs by its real path with no shell, in an environment built from empty with
// only the variables its item names, in a new empty folder of exec's own, and neither the program nor any argument may
// name a file in a notes folder picked in this run or in hetu's data, where a plugin could have written it
export function createExec(options: ExecOptions = {}): Exec {
  const ambient = options.ambient ?? process.env
  const lookup = options.path ?? ambient.PATH ?? ambient.Path
  const outputBytes = options.outputBytes ?? EXEC_OUTPUT_BYTES
  const limit = options.running ?? EXEC_RUNNING
  let home: string | null = null
  let view: View | null = null
  const ready = new Map<string, Ready>()
  const running = new Map<string, number>()
  const looks = createLooks(options.lookMs ?? LOOK_MS)
  let stopping = new AbortController()

  const provider: Provider = {
    async prepare(call: Call): Promise<Prepared | ProviderRefusal> {
      const now = view
      if (home === null || now === null) return refused('unavailable')
      if (call.action !== 'exec.run') return refused('invalid')
      const { command } = (call.args ?? {}) as { command?: unknown }
      if (!strings(command) || command.length === 0 || command.some(arg => arg === '')) return refused('invalid')
      // Only a plugin holds exec. A window and a content frame never do
      if (call.caller.kind !== 'plugin') return refused('not-granted')
      const held = now.plugins.get(call.caller.id)
      if (held === undefined) return refused('not-granted')
      const key = commandKey(command)
      const listed = held.commands.get(key)
      if (listed === undefined && !now.any.has(call.caller.id)) return refused('not-granted')
      const env = listed ?? held.env
      // The schema refuses these names in a manifest, so one here came past it
      if (env.some(name => envNameProblem(name) !== null)) return refused('not-granted')
      const { opening: { folder, dataDir }, runFolders } = now
      // A folder whose real path isn't known yet could hold anything the command names
      const known = runFolders.filter(real => real !== null)
      if (known.length < runFolders.length) return refused('unavailable')
      // Where the folder open now leads at this moment, beside where the run's folders led at their picks
      const open = folder === null ? null : await looks.folder(folder)
      if (folder !== null && open === null) return refused('unavailable')
      // A working folder as each run gets one, which doesn't exist: the same depth, with nothing in it
      const cwd = path.join(home, 'run-0')
      const found = await looks.inTurn(async () => {
        // The folders a command may take nothing from, by their real paths. One that doesn't exist holds nothing
        const roots = [...new Set([...known, ...(open === null ? [] : [open]), await resolvedDeep(dataDir)])]
        const program = await findProgram(command[0], { path: lookup, outside: roots })
        if (program === null) return refused('not-granted')
        for (const arg of command.slice(1)) {
          if (await reaches(arg, roots, cwd)) return refused('not-granted')
        }
        return program
      })
      if (found === null) return refused('unavailable')
      if (typeof found !== 'string') return found
      ready.set(call.callId, { key, program: found, env, runFolders })
      return { scope: {} }
    },

    async perform(call: Call, prepared: Prepared): Promise<unknown> {
      const kept = ready.get(call.callId)
      ready.delete(call.callId)
      const dir = home
      if (dir === null || view === null) throw refused('unavailable')
      // The command the router had judged, which is the one prepare settled or the call fails
      const command = prepared.scope.command ?? (call.args as { command?: unknown }).command
      if (kept === undefined || !strings(command) || commandKey(command) !== kept.key || call.caller.kind !== 'plugin') throw refused('failed')
      const id = call.caller.id
      const count = running.get(id) ?? 0
      if (count >= limit) throw refused('throttled')
      running.set(id, count + 1)
      const cwd = path.join(dir, `run-${randomBytes(8).toString('hex')}`)
      try {
        await mkdir(cwd)
        // Read last, with no await before the program starts. After a pick the folders prepare checked the command
        // against are no longer all of them, so it could run code from the folder picked
        if (view === null || !sameFolders(view.runFolders, kept.runFolders)) throw refused('unavailable')
        const ran = await runClean(kept.program, command.slice(1), {
          cwd, env: withDeclared(baseEnv(ambient), kept.env, ambient), maxOutput: outputBytes, deadline: call.deadline,
          // Killed when exec closes or when the call's signal aborts, a call the gate no longer lets on among them
          signal: call.signal instanceof AbortSignal ? AbortSignal.any([stopping.signal, call.signal]) : stopping.signal,
        })
        if (call.signal?.aborted === true) throw refused('stale')
        if (ran.timedOut) throw refused('timeout')
        return {
          code: ran.code, signal: ran.signal, stdout: ran.stdout.toString('utf8'), stderr: ran.stderr.toString('utf8'), truncated: ran.truncated,
        }
      } finally {
        const left = (running.get(id) ?? 1) - 1
        if (left <= 0) running.delete(id)
        else running.set(id, left)
        // A working folder that can't go now is swept with the other run- folders at the next start
        await rm(cwd, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
      }
    },

    release(call: Call): void {
      ready.delete(call.callId)
    },
  }

  const role: ExecRole = {
    stateChanged(next: ExecView): void {
      view = indexed(next)
    },
  }

  return {
    provider,
    role,

    async start(dataDir: string): Promise<void> {
      const dir = path.join(dataDir, 'host', 'exec')
      await mkdir(dir, { recursive: true })
      // Working folders a crash left mid-run
      for (const name of await readdir(dir)) {
        // A folder that can't go now is tried again at the next start, each run makes a new one
        if (name.startsWith('run-')) await rm(path.join(dir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => {})
      }
      stopping = new AbortController()
      home = dir
    },

    close(): void {
      home = null
      view = null
      ready.clear()
      stopping.abort()
    },
  }
}
