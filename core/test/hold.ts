import { spawn, type ChildProcess } from 'node:child_process'
import { TEST_HOOKS } from './waits.ts'

export const onWindows = process.platform === 'win32'

// Every helper still holding a file, so a test that fails or times out can't leave one behind for the next test
const live = new Set<ChildProcess>()

// Holds a file open from another process the way antivirus or a sync tool does, with the .NET FileShare flags given.
// Windows only. Node can't open a file without sharing, so the helper is PowerShell
export function holdOpen(file: string, share: 'None' | 'Read'): Promise<ChildProcess> {
  const script = `$f=[IO.File]::Open('${file.replace(/'/g, "''")}',[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::${share}); [Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep 30; $f.Close()`
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'pipe'] })
  live.add(child)
  return new Promise((resolve, reject) => {
    let err = ''
    child.stderr!.on('data', d => { err += d })
    child.stdout!.on('data', d => { if (String(d).includes('held')) resolve(child) })
    child.on('exit', code => {
      live.delete(child)
      reject(new Error(`hold helper exited ${code}: ${err}`))
    })
  })
}

export function release(child: ChildProcess): Promise<void> {
  return new Promise(resolve => {
    child.removeAllListeners('exit')
    if (child.exitCode !== null || child.signalCode !== null) {
      live.delete(child)
      return resolve()
    }
    child.on('exit', () => {
      live.delete(child)
      resolve()
    })
    child.kill()
  })
}

// How long a file stays held before it is let go, for a test of code that retries on a held file. It is bound twice. It
// stays above the hold: the first retry's backoff, so the code under test is seen to wait and then succeed. It stays
// under the retry window of about 2.5 s that retried() in lib/disk.ts gives up after, or the code would fail and not
// succeed. It is also short enough to keep the test quick
export const HELD_MS = 300

// Lets go of the file after ms, while the code under test is waiting on it
export function releaseAfter(child: ChildProcess, ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(() => resolve(release(child)), ms))
}

// For afterEach, before the temp folder is removed
export async function releaseAll(): Promise<void> {
  await Promise.all([...live].map(release))
}

// PowerShell takes a second or more to start. On a busy shared Windows runner the first test of a file to hold one took
// 10 s and once more than 15 s where the holds after it took about 2 s at most, so a test that holds a file gets the
// limit of a hook, which starts and stops processes too: 30 s locally and longer under CI
export const HOLD_TIMEOUT = TEST_HOOKS
