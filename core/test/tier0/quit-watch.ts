// Diagnostic, never merged: writes, for each quit, when each step ended, and for a slow
// one what was still running and how the disk answered meanwhile
import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { logged } from './log.ts'

const out = process.env.HETU_QUIT_PROBE ?? path.join(process.cwd(), 'quit-probe.txt')
const say = (line: string) => appendFileSync(out, `${new Date().toISOString().slice(11, 23)} ${line}\n`)

// Every process of the app and what it started, by kind only
const LIST = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "hetu|electron|git|cmd|WerFault|conhost" } | ForEach-Object { $t = if ($_.CommandLine -match "--type=([a-z-]+)") { $matches[1] } else { "-" }; $h = (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue); $w = ($h.Threads | ForEach-Object { "$($_.ThreadState):$($_.WaitReason)" } | Group-Object | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ","; "$($_.ProcessId)<$($_.ParentProcessId) $($_.Name) $t cpu=$([math]::Round($h.CPU,1)) threads=$($_.ThreadCount) handles=$($_.HandleCount) $w" }'
const list = () => new Promise<string>(resolve => {
  if (process.platform !== 'win32') return resolve('not Windows')
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST], { encoding: 'utf8', timeout: 15_000 }, (err, stdout) => resolve(err ? `list failed ${err.message.slice(0, 60)}` : stdout.trim().split(/\r?\n/).join('\n      ')))
})

// One small write with a sync, a rename and a delete four times a second in a process of its own, each over 300 ms told
const DISK = `const fs=require('fs'),p=require('path');const f=p.join(process.argv[1],'disk-probe-'+process.pid);setInterval(()=>{const a=Date.now();const h=fs.openSync(f,'w');fs.writeSync(h,'x');fs.fsyncSync(h);fs.closeSync(h);const b=Date.now();fs.renameSync(f,f+'r');fs.unlinkSync(f+'r');const c=Date.now();if(c-a>300)console.log(a+' sync '+(b-a)+' delete '+(c-b))},250)`

// Watches one quit from just before it is asked. The answer writes what was seen, once the process is gone or given up on
export function watchQuit(name: string, data: string, child: ChildProcess): (quitMs: number | null) => Promise<void> {
  const stalls: string[] = []
  const disk = spawn(process.execPath, ['-e', DISK, process.env.TEMP ?? '/tmp'], { stdio: ['ignore', 'pipe', 'ignore'] })
  disk.stdout.on('data', got => stalls.push(...String(got).trim().split('\n')))
  const asked = Date.now()
  let over = false
  const watched = (async () => {
    for (const after of [3_500, 6_000, 12_000, 25_000, 60_000]) {
      while (!over && Date.now() - asked < after) await new Promise(resolve => setTimeout(resolve, 50))
      if (over) return
      say(`  ${name}: still there ${Date.now() - asked} ms after the quit was asked, shell exit ${child.exitCode}\n      ${await list()}`)
    }
  })()
  return async quitMs => {
    over = true
    await watched
    disk.kill()
    const lines = (await readFile(path.join(data, 'quit-steps.txt'), 'utf8').catch(() => '')).trim().split('\n').filter(line => Number(line.slice(0, 13)) >= asked - 50)
    const steps = lines.map(line => `${line.slice(14)} ${Number(line.slice(0, 13)) - asked}`).join(', ')
    say(`${name}: quit ${quitMs} ms | ${steps}`)
    if (quitMs !== null && quitMs <= 3500) return
    const events = (await logged(data)).slice(-14).map(record => record.event).join(', ')
    say(`  ${name} SLOW: events ${events}\n      disk ${stalls.filter(line => line !== '').map(line => `${Number(line.split(' ')[0]) - asked} ${line.slice(14)}`).join(' ; ') || 'no stall over 300 ms'}`)
  }
}
