import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, open, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { envNameProblem } from '../api/exec.ts'

// How history and exec start a program: an environment built from empty, the program by its real absolute path and no
// shell. Nothing of hetu's own environment reaches a command unless it is named

export type Env = Record<string, string>
type Ambient = Readonly<Record<string, string | undefined>>

// A variable's value by name. Windows reads names without case, and only process.env itself does that for a lookup
function lookup(ambient: Ambient, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== 'win32') return Object.hasOwn(ambient, name) ? ambient[name] : undefined
  const upper = name.toUpperCase()
  for (const [key, value] of Object.entries(ambient)) {
    if (key.toUpperCase() === upper) return value
  }
  return undefined
}

// Node starts a Windows process with these whether the caller names them or not: libuv copies each one that is missing
// from its own environment. PATH and SystemRoot are among them and set apart below
const WINDOWS_CARRIED = ['HOMEDRIVE', 'HOMEPATH', 'LOGONSERVER', 'SystemDrive', 'TEMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'windir']

// What every command starts with. Nothing on macOS and Linux. On Windows an environment can't start empty, so the
// base sets what libuv would carry over anyway, on purpose: who the user is and where Windows is, as hetu has them, and
// a PATH of System32 alone, so hetu's own PATH reaches a command only when it is named
export function baseEnv(ambient: Ambient = process.env, platform: NodeJS.Platform = process.platform): Env {
  const env: Env = Object.create(null)
  if (platform !== 'win32') return env
  const root = lookup(ambient, 'SystemRoot', platform) ?? 'C:\\Windows'
  env.SystemRoot = root
  env.PATH = path.win32.join(root, 'System32')
  for (const name of WINDOWS_CARRIED) {
    const value = lookup(ambient, name, platform)
    if (value !== undefined) env[name] = value
  }
  return env
}

// env with one variable set. On Windows a name already there in another case is the same variable, so it goes first
export function setVariable(env: Env, name: string, value: string, platform: NodeJS.Platform = process.platform): void {
  if (platform === 'win32') {
    const upper = name.toUpperCase()
    for (const key of Object.keys(env)) {
      if (key.toUpperCase() === upper) delete env[key]
    }
  }
  env[name] = value
}

// base with the variables named, each with the value hetu itself has. A name that is unset is left out, and so is one
// that makes a program load code or is no name at all, whatever list it came in
export function withDeclared(base: Env, names: readonly string[], ambient: Ambient = process.env, platform: NodeJS.Platform = process.platform): Env {
  const env: Env = Object.assign(Object.create(null), base)
  for (const name of names) {
    if (envNameProblem(name) !== null) continue
    const value = lookup(ambient, name, platform)
    if (value !== undefined) setVariable(env, name, value, platform)
  }
  return env
}

// The null device as git takes it for a config file. Node's os.devNull on Windows is \\.\nul, which git refuses
export function nullDevice(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'NUL' : '/dev/null'
}

// Windows and macOS volumes compare names without case
const foldsCase = (platform: NodeJS.Platform) => platform === 'win32' || platform === 'darwin'

// A path the way Windows opens it: each name loses the dots and spaces at its end, so notes.\a.md opens notes\a.md.
// Node's own lookups keep them. Elsewhere the path as it is
export function asOpened(file: string, platform: NodeJS.Platform = process.platform): string {
  if (platform !== 'win32') return file
  return file.split(/([\\/]+)/).map((part, i) => {
    if (i % 2 === 1 || part === '.' || part === '..' || /^[A-Za-z]:$/.test(part)) return part
    const trimmed = part.replace(/[. ]+$/, '')
    // A name of dots and spaces alone names the folder it is in
    return trimmed === '' && part !== '' ? '.' : trimmed
  }).join('')
}

// A path that goes through a share: \\server\share, //server/share and the \\?\UNC and \\.\ forms. A share can lead
// back to this machine's own disks (\\localhost\C$), and where one leads can't be told from its name
export function throughShare(file: string, platform: NodeJS.Platform = process.platform): boolean {
  return platform === 'win32' && /^[\\/]{2}/.test(file) && !/^[\\/]{2}[?.][\\/][A-Za-z]:/.test(file)
}

// Whether target is the folder or lies under it. Both are real paths from the OS
export function inside(folder: string, target: string, platform: NodeJS.Platform = process.platform): boolean {
  const [outer, inner] = foldsCase(platform) ? [folder.toLowerCase(), target.toLowerCase()] : [folder, target]
  return inner === outer || inner.startsWith(outer.endsWith(path.sep) ? outer : outer + path.sep)
}

// The real path of the deepest part of a path that exists, with the names under it that don't. A path that can't be
// resolved comes back as written
export async function resolvedDeep(file: string): Promise<string> {
  let current = file
  const rest: string[] = []
  for (;;) {
    const real = await realpath(current).catch(() => null)
    if (real !== null) return path.join(real, ...rest)
    const parent = path.dirname(current)
    if (parent === current) return file
    rest.unshift(path.basename(current))
    current = parent
  }
}

// The real path of each folder that exists. One that doesn't holds nothing a program could be found in
async function realFolders(folders: readonly string[]): Promise<string[]> {
  const real: string[] = []
  for (const folder of folders) {
    const found = await realpath(folder).catch(() => null)
    if (found !== null) real.push(found)
  }
  return real
}

// A shell would run these, and Node refuses to start one without a shell
const scripts = new Set(['.cmd', '.bat'])
// What Windows adds to a name with no extension, in this order. Never PATHEXT, which a user can point at scripts
const extensions = ['.exe', '.com']

// The file as a program to run: its real path when it is a file the user may execute, outside every folder named and
// no script
async function runnable(file: string, outside: readonly string[], platform: NodeJS.Platform): Promise<string | null> {
  const info = await stat(file).catch(() => null)
  if (info === null || !info.isFile()) return null
  const real = await realpath(file).catch(() => null)
  if (real === null) return null
  if (platform === 'win32' && scripts.has(path.extname(real).toLowerCase())) return null
  if (platform !== 'win32' && !await access(real, constants.X_OK).then(() => true, () => false)) return null
  return outside.some(folder => inside(folder, real, platform)) ? null : real
}

export type FindOptions = {
  // The PATH to search, hetu's own
  path: string | undefined
  // Folders a command may run nothing from: a program found inside one, or through a link into one, is passed over
  outside: readonly string[]
  platform?: NodeJS.Platform
}

// A program by an absolute path or by a bare name looked up on the path, as its real absolute path, or null. Entries
// that aren't absolute are skipped, so the working directory is never searched, and a name with a folder in it is
// refused for the same reason
export async function findProgram(name: string, options: FindOptions): Promise<string | null> {
  const platform = options.platform ?? process.platform
  const outside = await realFolders(options.outside)
  const spellings = (file: string) => (platform === 'win32' && path.extname(file) === '' ? extensions.map(extension => file + extension) : [file])
  const firstOf = async (file: string) => {
    for (const spelling of spellings(file)) {
      const found = await runnable(spelling, outside, platform)
      if (found !== null) return found
    }
    return null
  }
  if (path.isAbsolute(name)) return firstOf(name)
  if (name === '' || name.includes('/') || name.includes('\\')) return null
  for (const folder of (options.path ?? '').split(path.delimiter)) {
    if (folder === '' || !path.isAbsolute(folder)) continue
    const found = await firstOf(path.join(folder, name))
    if (found !== null) return found
  }
  return null
}

// More than Git for Windows' launcher holds, about 45 KB, and less than the git it starts
const LAUNCHER_BYTES = 1024 * 1024
const wide = (text: string) => Buffer.from(text, 'utf16le')
// What each launcher since 2016 says when it finds no install around it, among the strings in its bytes
const LAUNCHER_SAYS = wide('Top-level not found: %s')
// The folder a launcher starts its git from, as its bytes name it. From 2026 the name is set when it is built. Before,
// it was mingw and the bits of the launcher, or a folder for ARM where the machine is one and the install has it
const LAUNCHER_NAMES: readonly { folder: string, text: Buffer, unless: readonly string[] }[] = [
  { folder: 'ucrt64', text: wide('UCRT64\\bin\0'), unless: [] },
  { folder: 'mingw64', text: wide('MINGW64\\bin\0'), unless: [] },
  { folder: 'mingw64', text: wide('mingw%d\\bin\0'), unless: ['clangarm64', 'arm64'] },
]

// Whether the bytes begin a 64-bit x86 Windows program
function isX64Program(bytes: Buffer): boolean {
  if (bytes.length < 64 || bytes.toString('latin1', 0, 2) !== 'MZ') return false
  const at = bytes.readUInt32LE(60)
  return at + 6 <= bytes.length && bytes.toString('latin1', at, at + 4) === 'PE\0\0' && bytes.readUInt16LE(at + 4) === 0x8664
}

// The one entry of LAUNCHER_NAMES a file's bytes hold when it is Git for Windows' launcher, null for any other file, one
// too large to be it and one that can't be read
async function launcherNames(file: string): Promise<typeof LAUNCHER_NAMES[number] | null> {
  const handle = await open(file, 'r').catch(() => null)
  if (handle === null) return null
  try {
    const { size } = await handle.stat()
    if (size > LAUNCHER_BYTES) return null
    const bytes = Buffer.alloc(size)
    await handle.read(bytes, 0, size, 0)
    if (!isX64Program(bytes) || !bytes.includes(LAUNCHER_SAYS)) return null
    const names = LAUNCHER_NAMES.filter(({ text }) => bytes.includes(text))
    return names.length === 1 ? names[0] : null
  } catch {
    return null
  } finally {
    // Only read from, so a close that fails loses nothing
    await handle.close().catch(() => {})
  }
}

// Git for Windows' git.exe in cmd or bin is a launcher: it starts the real git and waits, so ending it leaves the real one
// at work. For one of those found by findProgram, the git it would start itself, when that is a file that may run outside
// the same folders, else the program found. What tells a launcher and its git is the launcher's own bytes, never what
// lies beside it: somebody who can't write in its folder may still be able to make a ucrt64 or mingw64 next to it
export async function behindLauncher(found: string, options: Omit<FindOptions, 'path'>): Promise<string> {
  const platform = options.platform ?? process.platform
  const [folder, name] = [path.dirname(found), path.basename(found)]
  if (platform !== 'win32' || name.toLowerCase() !== 'git.exe' || !['cmd', 'bin'].includes(path.basename(folder).toLowerCase())) return found
  const root = path.dirname(folder)
  // In mingw64\bin a launcher looks for the install one folder further up
  if (path.basename(root).toLowerCase() === 'mingw64') return found
  const names = await launcherNames(found)
  if (names === null) return found
  for (const other of names.unless) {
    if (await stat(path.join(root, other, 'bin')).then(() => true, () => false)) return found
  }
  return await runnable(path.join(root, names.folder, 'bin', name), await realFolders(options.outside), platform) ?? found
}

export type RunOptions = {
  cwd: string
  env: Env
  // Written to the program's stdin, which is then closed. With none it is closed at once
  input?: Buffer | string
  // What is kept of stdout and of stderr, each. More is dropped and the program runs on
  maxOutput: number
  // ms since the epoch. A program still running then is ended
  deadline?: number
  // Ends the program when aborted
  signal?: AbortSignal
  // Told when the program was ended here, by the signal or at the deadline, and a process it started still holds its
  // output, as the real git does once a git.exe of Git for Windows that only starts it is ended. over resolves
  // once the last such process lets go. With no left, or for a program that ended by itself, the output is closed under
  // them
  left?: (over: Promise<void>) => void
}

export type Ran = { code: number | null, signal: string | null, stdout: Buffer, stderr: Buffer, truncated: boolean, timedOut: boolean }

// The longest delay a timer takes
const MAX_TIMER_MS = 2 ** 31 - 1
// How long output a program wrote before it ended may take to drain once it has
const EXIT_GRACE_MS = 200

// Runs a program by its path with the arguments as they are: no shell, no window, the environment exactly as given.
// Rejects when the program can't start. A program ended at the deadline resolves with timedOut
export function runClean(program: string, args: readonly string[], options: RunOptions): Promise<Ran> {
  return new Promise((resolve, reject) => {
    if (options.signal?.aborted === true) {
      reject(new Error('aborted before the program started'))
      return
    }
    const child = spawn(program, [...args], {
      cwd: options.cwd, env: options.env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    })
    let truncated = false
    let timedOut = false
    const collect = (stream: NodeJS.ReadableStream) => {
      const pieces: Buffer[] = []
      let size = 0
      stream.on('data', (piece: Buffer) => {
        const room = options.maxOutput - size
        if (piece.length > room) truncated = true
        if (room <= 0) return
        const kept = piece.length > room ? piece.subarray(0, room) : piece
        pieces.push(kept)
        size += kept.length
      })
      return () => Buffer.concat(pieces)
    }
    const stdout = collect(child.stdout)
    const stderr = collect(child.stderr)
    let cut = false
    // kill answers false for a program that has already ended by itself
    const end = () => { cut = child.kill() || cut }
    const left = options.deadline === undefined ? null : Math.min(Math.max(0, options.deadline - Date.now()), MAX_TIMER_MS)
    const timer = left === null ? null : setTimeout(() => {
      timedOut = true
      end()
    }, left)
    options.signal?.addEventListener('abort', end, { once: true })
    let grace: NodeJS.Timeout | null = null
    let settled = false
    const done = () => {
      settled = true
      if (timer !== null) clearTimeout(timer)
      if (grace !== null) clearTimeout(grace)
      options.signal?.removeEventListener('abort', end)
    }
    const answer = (code: number | null, signal: string | null, over?: Promise<void>) => {
      if (settled) return
      done()
      // A child of the program may still hold the pipes. What it writes later is the child's, not the program's
      if (cut && over !== undefined && options.left !== undefined) options.left(over)
      else {
        child.stdout.destroy()
        child.stderr.destroy()
      }
      resolve({ code, signal, stdout: stdout(), stderr: stderr(), truncated, timedOut })
    }
    child.on('error', err => {
      if (settled) return
      done()
      reject(err)
    })
    // The pipes close once every process holding them has ended, which a child the program left running can put off
    // for as long as it likes. So the answer comes when the program itself has ended and its output drained, or a
    // moment after it ended at the latest
    child.on('exit', (code, signal) => {
      const over = new Promise<void>(resolve => child.once('close', () => resolve()))
      grace = setTimeout(() => answer(code, signal, over), EXIT_GRACE_MS)
    })
    child.on('close', (code, signal) => answer(code, signal))
    // A program that ends without reading its input closes the pipe under the write
    child.stdin.on('error', () => {})
    child.stdin.end(options.input ?? '')
  })
}
