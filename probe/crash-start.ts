// Diagnostic, never merged: a start whose data folder holds a lock naming another live program, as after a crash whose
// process number was given out again, and how often Windows gives one out again
import { execFile, spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import { _electron as electron } from 'playwright'
import { drivenApp, processEnv, sleep } from '../core/test/tier0/instance.ts'

const run = promisify(execFile)
const ps = async (command: string) => (await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]).catch(err => ({ stdout: `failed ${String(err).slice(0, 80)}` }))).stdout.trim()
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM' } }

async function begin(name: string, lock: string | null) {
  const data = await mkdtemp(path.join(os.tmpdir(), 'hetu-crash-'))
  await mkdir(data, { recursive: true })
  if (lock !== null) await writeFile(path.join(data, 'hetu.lock'), lock)
  const from = Date.now()
  const asked = electron.launch({ executablePath: drivenApp(), args: [], timeout: 40_000, env: { ...processEnv(), HETU_DATA_DIR: data, HETU_QUIET_WINDOWS: 'hidden' } })
  const looked = (async () => {
    await sleep(15_000)
    return ps('Get-Process hetu -ErrorAction SilentlyContinue | ForEach-Object { "$($_.MainWindowTitle)|$($_.Threads.Count)" }')
  })()
  const end = await asked.then(app => ({ app }), (err: Error) => ({ err }))
  const ms = Date.now() - from
  console.log(`${name}: ${'app' in end ? 'started' : `failed, ${end.err.message.split('\n')[0]}`} after ${ms} ms`)
  console.log(`${name}: at 15 s the hetu windows: ${(await looked).split(/\r?\n/).join(' ; ')}`)
  console.log(`${name}: the lock then names ${(await readFile(path.join(data, 'hetu.lock'), 'utf8').catch(() => 'nothing')) === lock ? 'what it named before' : 'another'}`)
  if ('app' in end) await end.app.evaluate(({ app }) => app.exit(0)).catch(() => {})
  await run('taskkill', ['/im', 'hetu.exe', '/T', '/F']).catch(() => {})
}

// Numbers of processes just killed, watched for 10 s while others start, as a crash and the start after it do
async function reuse() {
  let watched = 0
  let again = 0
  const first: number[] = []
  const until = Date.now() + 240_000
  while (Date.now() < until) {
    const children = Array.from({ length: 8 }, () => spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' }))
    await sleep(700)
    const pids = children.map(child => child.pid!)
    await Promise.all(children.map(child => new Promise(resolve => { child.once('exit', resolve); child.kill('SIGKILL') })))
    const killed = Date.now()
    const back = new Set<number>()
    const load = (async () => { while (Date.now() - killed < 10_000) await Promise.all([1, 2, 3].map(() => run('git', ['--version']).catch(() => {}))) })()
    while (Date.now() - killed < 10_000) {
      for (const pid of pids) if (!back.has(pid) && alive(pid)) { back.add(pid); first.push(Date.now() - killed) }
      await sleep(5)
    }
    await load
    watched += pids.length
    again += back.size
  }
  console.log(`reuse: ${again} of ${watched} numbers named a live process again within 10 s, first after ${first.sort((a, b) => a - b).slice(0, 12).join(', ')} ms`)
}

await begin('no lock', null)
await begin('a dead number', String(spawn(process.execPath, ['-e', '0']).pid))
await begin('a live program', String(process.pid))
await begin('the System process', '4')
await reuse()
