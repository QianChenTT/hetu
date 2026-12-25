// Diagnostic, never merged: quits hetu again and again and writes, for each quit, when each step ended, and for a slow
// one what was still running and how the disk answered meanwhile
import { execFile, spawn } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { it } from 'vitest'
import { logged } from './log.ts'
import { profiles, start, type Profile } from './instance.ts'

const out = process.env.HETU_QUIT_PROBE ?? path.join(process.cwd(), 'quit-probe.txt')
const say = (line: string) => appendFileSync(out, `${new Date().toISOString().slice(11, 23)} ${line}\n`)

// Every process of the app and what it started, by kind only
const LIST = 'Get-CimInstance Win32_Process | Where-Object { $_.Name -match "hetu|electron|git|cmd|WerFault|conhost" } | ForEach-Object { $t = if ($_.CommandLine -match "--type=([a-z-]+)") { $matches[1] } else { "-" }; $h = (Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue); $w = ($h.Threads | ForEach-Object { "$($_.ThreadState):$($_.WaitReason)" } | Group-Object | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ","; "$($_.ProcessId)<$($_.ParentProcessId) $($_.Name) $t threads=$($_.ThreadCount) handles=$($_.HandleCount) $w" }'
const list = () => new Promise<string>(resolve => {
  if (process.platform !== 'win32') return resolve('not Windows')
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST], { encoding: 'utf8', timeout: 15_000 }, (err, stdout) => resolve(err ? `list failed ${err.message.slice(0, 60)}` : stdout.trim().split(/\r?\n/).join('\n      ')))
})

// One small write with a sync, a rename and a delete four times a second in a process of its own, each over 300 ms told
const DISK = `const fs=require('fs'),p=require('path');const f=p.join(process.argv[1],'disk-probe-'+process.pid);setInterval(()=>{const a=Date.now();const h=fs.openSync(f,'w');fs.writeSync(h,'x');fs.fsyncSync(h);fs.closeSync(h);const b=Date.now();fs.renameSync(f,f+'r');fs.unlinkSync(f+'r');const c=Date.now();if(c-a>300)console.log(a+' sync '+(b-a)+' delete '+(c-b))},250)`

export function quitLoop(name: string, profile: Profile, seeded: boolean, minutes: number) {
  let end = 0
  for (let n = 1; n <= 400; n++) it(`quits over and over: ${name} ${n}`, { timeout: 400_000 }, async context => {
    if (end === 0) say(`${name}: gits at once ${process.env.HETU_PROBE_BLOBS ?? 'not set'}`)
    end ||= Date.now() + minutes * 60_000
    if (Date.now() > end) return
    const stalls: string[] = []
    const disk = spawn(process.execPath, ['-e', DISK, process.env.TEMP ?? '/tmp'], { stdio: ['ignore', 'pipe', 'ignore'] })
    disk.stdout.on('data', data => stalls.push(...String(data).trim().split('\n')))
    try {
      {
        const instance = await start(context, { profile, seeded, quitHangMs: 90_000 })
        const child = instance.app.process()
        const asked = Date.now()
        let over = false
        const watched = (async () => {
          for (const after of [4_000, 9_000, 16_000, 30_000, 60_000]) {
            while (!over && Date.now() - asked < after) await new Promise(resolve => setTimeout(resolve, 50))
            if (over) return
            say(`  ${name} ${n}: still there ${Date.now() - asked} ms after quit() was called, shell exit ${child.exitCode}\n      ${await list()}`)
          }
        })()
        let quitMs: number | null = null
        let failed = ''
        try {
          quitMs = (await instance.quit()).quitMs
        } catch (err) {
          failed = String(err).slice(0, 160)
        }
        over = true
        await watched
        const total = Date.now() - asked
        const lines = (await readFile(path.join(instance.data, 'quit-steps.txt'), 'utf8').catch(() => '')).trim().split('\n').filter(line => line !== '')
        const first = Number(lines[0]?.split(' ')[0] ?? 0)
        const steps = lines.map(line => `${line.slice(14)} ${Number(line.slice(0, 13)) - first}`).join(', ')
        say(`${name} ${n}: quit ${quitMs} ms, before-quit ${first - asked} ms after quit() was called, ${total} in all ${failed}| ${steps}`)
        if (quitMs === null || quitMs > 4000) {
          const events = (await logged(instance.data)).slice(-14).map(record => record.event).join(', ')
          say(`  ${name} ${n} SLOW: events ${events}\n      disk ${stalls.map(line => { const [at, ...rest] = line.split(' '); return [Number(at) - first, ...rest] }).filter(([at]) => Number(at) > -8000).map(line => line.join(' ')).join(' ; ') || 'no stall over 300 ms'}`)
        }
      }
    } finally {
      disk.kill()
    }
  })
}
export { profiles }
