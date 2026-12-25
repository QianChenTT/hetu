import { execFile, spawn } from 'node:child_process'
import { chmod, mkdir, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import { type Env, findProgram } from '../lib/clean-env.ts'
import { ask, cleanup, commitOf, logOf, place, started } from './modules/history/helpers.ts'
import { CORE_ANSWER, LONG_TEST_BODY } from './waits.ts'

// A throwaway probe, never merged. Git for Windows' git.exe in cmd and bin starts the real git and waits for it. What
// happens when history runs the real one straight: does it commit, read a log and find its own parts in history's clean
// environment, and does ending it leave a git behind. Each fact is printed on a line of its own, [probe] first
//
// Off Windows a script stands in for the launcher, only to try the probe itself

type Ran = { program: string, args: readonly string[], cwd: string, env: Env }
// Every program history starts, as it hands it to runClean
const { seen } = vi.hoisted(() => ({ seen: [] as Ran[] }))
vi.mock('../lib/clean-env.ts', async original => {
  const real = await original<typeof import('../lib/clean-env.ts')>()
  return {
    ...real,
    runClean: (program: string, args: readonly string[], options: Parameters<typeof real.runClean>[2]) => {
      seen.push({ program, args, cwd: options.cwd, env: options.env })
      return real.runClean(program, args, options)
    },
  }
})

const win = process.platform === 'win32'
const gitName = win ? 'git.exe' : 'git'
const run = promisify(execFile)
const say = (what: string, fact: unknown) => console.log(`[probe] ${what}: ${typeof fact === 'string' ? fact : JSON.stringify(fact)}`)
const exists = (file: string) => stat(file).then(() => true, () => false)

afterEach(cleanup)

// The folder git is installed in. Off Windows one laid out the same, its launcher a script and its real git a link
async function install(base: string): Promise<{ root: string, found: string }> {
  const found = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
  if (win) return { root: path.dirname(path.dirname(found)), found }
  const root = path.join(base, 'Git')
  for (const dir of ['cmd', 'ucrt64/bin']) await mkdir(path.join(root, dir), { recursive: true })
  await symlink(found, path.join(root, 'ucrt64', 'bin', 'git'))
  const launcher = path.join(root, 'cmd', 'git')
  await writeFile(launcher, `#!/bin/sh\n'${found}' "$@"\nexit $?\n`)
  await chmod(launcher, 0o755)
  return { root, found: launcher }
}

type Process = { pid: number, parent: number, file: string, line: string }
// Every git that runs now
async function gits(): Promise<Process[]> {
  if (!win) {
    const { stdout } = await run('ps', ['-axww', '-o', 'pid=,ppid=,command='])
    return stdout.split('\n').map(line => /^\s*(\d+)\s+(\d+)\s+(\S+)(.*)$/.exec(line)).filter(found => found !== null)
      .map(([, pid, parent, file, rest]) => ({ pid: Number(pid), parent: Number(parent), file: file!, line: `${file}${rest}` }))
  }
  // Encoded, so no quote of it is read twice, and a line a process with tabs between, whatever this PowerShell's JSON does
  const script = 'Get-CimInstance Win32_Process -Filter "Name=\'git.exe\'" | ForEach-Object { [Console]::Out.WriteLine(($_.ProcessId, $_.ParentProcessId, $_.ExecutablePath, $_.CommandLine) -join "`t") }'
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true })
  return stdout.split(/\r?\n/).filter(line => line !== '').map(line => {
    const [pid, parent, file, ...rest] = line.split('\t')
    return { pid: Number(pid), parent: Number(parent), file: file ?? '', line: rest.join('\t') }
  })
}

// Starts the program it is sent with its own stdin, tells how that goes and ends it on any other message
const HOLDER = `let child
process.on('message', message => {
  if (child !== undefined) return child.kill()
  child = require('node:child_process').spawn(message.program, message.args, { cwd: message.cwd, env: message.env, shell: false, windowsHide: true, stdio: ['inherit', 'pipe', 'pipe'] })
  child.stdout.resume()
  child.stderr.resume()
  child.on('spawn', () => process.send({ what: 'started', pid: child.pid }))
  child.on('exit', () => process.send({ what: 'exit' }))
  child.on('close', () => process.send({ what: 'close' }))
})`

it('runs the real git straight and looks at what is left when it is ended', async () => {
  const began = Date.now()
  const { base } = await place()
  const { root, found } = await install(base)
  say('git history finds on the PATH today', found)
  const all: { name: string, file: string }[] = []
  for (const name of ['cmd', 'bin', 'mingw64', 'ucrt64', 'clangarm64', 'mingw32']) {
    const file = path.join(root, name, ...(name === 'cmd' || name === 'bin' ? [] : ['bin']), gitName)
    const info = await stat(file).catch(() => null)
    say(`${name} has a git`, info === null ? 'no' : { file, bytes: info.size })
    if (info !== null) all.push({ name, file })
  }

  // 1, history itself on each git, by a PATH of that git's folder alone
  const held: { name: string, marker: string, ran: Ran }[] = []
  const works: Record<string, boolean> = {}
  for (const { name, file } of all) {
    const where = await place()
    seen.length = 0
    const note = (text: string) => writeFile(path.join(where.notes, 'a.md'), text)
    await note('one')
    const history = await started(where, { path: path.dirname(file) })
    const start = Date.now()
    const first = await ask(history, 'history.commit', { paths: ['a.md'], message: 'first' })
    say(`${name}, first commit`, first)
    await note('two')
    const second = await commitOf(history, ['a.md'], 'second').catch(String)
    const took = Date.now() - start
    const log = await logOf(history, 'a.md').catch(String)
    const read = typeof second === 'string' ? await ask(history, 'history.read', { path: 'a.md', commit: second }) : null
    say(`${name}, log`, Array.isArray(log) ? log.map(entry => entry.message) : String(log))
    say(`${name}, text read back`, read)
    say(`${name}, two commits took`, `${took} ms`)
    works[name] = Array.isArray(log) && log.length === 2 && (read as { text?: string } | null)?.text === 'two'

    const ran = seen.at(-1)
    if (ran === undefined) continue
    say(`${name}, program history ran`, ran.program)
    say(`${name}, its PATH`, ran.env.PATH ?? 'none')
    const plain = async (...args: string[]) => {
      try {
        const { stdout, stderr } = await run(ran.program, args, { cwd: ran.cwd, env: ran.env, windowsHide: true })
        return { ok: true, out: stdout.trim(), err: stderr.trim() }
      } catch (err) {
        return { ok: false, out: '', err: String(err) }
      }
    }
    say(`${name}, --version`, await plain('--version'))
    const own = await plain('--exec-path')
    say(`${name}, --exec-path`, { ...own, exists: await exists(own.out) })

    // 2, a hook in the repo with history's own arguments, then with git's defaults to show that it would run
    const dir = ran.args.find(arg => arg.startsWith('--git-dir='))!
    const repo = dir.slice('--git-dir='.length)
    const fixed = ran.args.slice(0, ran.args.lastIndexOf('-c') + 2)
    const mark = path.join(where.base, 'hook-ran')
    await mkdir(path.join(repo, 'hooks'), { recursive: true })
    await writeFile(path.join(repo, 'hooks', 'reference-transaction'), `#!/bin/sh\necho ran > '${mark.replaceAll('\\', '/')}'\n`, { mode: 0o755 })
    const off = await plain(...fixed, 'update-ref', 'refs/heads/off', 'refs/heads/main')
    say(`${name}, hook ran with history's arguments`, { ran: await exists(mark), ok: off.ok, err: off.err })
    works[name] &&= !await exists(mark) && off.ok && own.ok && await exists(own.out)
    const on = await plain(dir, 'update-ref', 'refs/heads/on', 'refs/heads/main')
    say(`${name}, hook ran with git's defaults`, { ran: await exists(mark), ok: on.ok, err: on.err })
    held.push({ name, marker: dir, ran: { ...ran, args: [...fixed, 'hash-object', '-w', '--no-filters', '--stdin'] } })
  }

  // 3, each git held at work by a stdin left open, then ended as a close of history ends it. Node closes a child's stdin
  // once that child has ended, which would let the git behind a launcher finish, so a node between holds the stdin and
  // ends the git when told
  const running = await Promise.all(held.map(async ({ name, marker, ran }) => {
    const holder = spawn(process.execPath, ['-e', HOLDER], { stdio: ['pipe', 'ignore', 'inherit', 'ipc'], windowsHide: true })
    const told = new Set<string>()
    let pid = 0
    holder.on('message', (message: { what: string, pid?: number }) => { told.add(message.what); pid = message.pid ?? pid })
    const until = (what: string) => expect.poll(() => told.has(what), { timeout: CORE_ANSWER, message: `${name} ${what}` }).toBe(true)
    holder.send(ran)
    await until('started')
    return { name, marker, pid, end: async () => { holder.send('end'); await until('exit') }, closed: () => told.has('close'), over: () => { holder.stdin!.destroy(); holder.kill() } }
  }))
  const of = (listed: Process[], marker: string) => listed.filter(each => each.line.includes(marker)).map(({ pid, parent, file }) => ({ pid, parent, file }))
  // A launcher needs a moment to start the real one, so the look comes after a wait and not at the first process seen
  await new Promise(resolve => setTimeout(resolve, 2000)) // no event tells that a launcher has started its git
  const before = await gits()
  for (const { name, marker, pid } of running) say(`${name}, at work (started as ${pid})`, of(before, marker))
  await Promise.all(running.map(each => each.end()))
  await new Promise(resolve => setTimeout(resolve, 1000)) // a git that is ending gets a second before it counts as left
  const after = await gits()
  const left: Record<string, number> = {}
  for (const { name, marker, closed } of running) {
    const still = of(after, marker)
    left[name] = still.length
    say(`${name}, still there 1 s after it was ended`, { gits: still, outputClosed: closed() })
  }
  // What is left ends with its stdin
  for (const each of running) each.over()
  await expect.poll(async () => { const listed = await gits(); return running.flatMap(({ marker }) => of(listed, marker)).length }, { timeout: CORE_ANSWER }).toBe(0)

  for (const { name, marker } of running) say(`ANSWER ${name}`, { commitsReadsPartsFoundHooksOff: works[name], processesAtWork: of(before, marker).length, leftAfterEnding: left[name] })
  say('took', `${Date.now() - began} ms`)
  // The launcher leaves its git behind and one git of the install works and leaves nothing
  expect(left[path.basename(path.dirname(found))] ?? 0).toBeGreaterThan(0)
  expect(running.some(({ name, marker }) => works[name] && left[name] === 0 && of(before, marker).length === 1)).toBe(true)
}, LONG_TEST_BODY)
