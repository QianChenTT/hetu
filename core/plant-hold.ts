import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { holdOpen, release } from './test/hold.ts'
// A run folder with one file held by another process for ms, removed as the test removes it and with retries
for (const [ms, maxRetries] of [[700, 0], [700, 5], [60_000, 5]] as const) {
  const run = await mkdtemp(path.join(tmpdir(), 'hold-'))
  await mkdir(path.join(run, 'data'))
  const file = path.join(run, 'data', 'held.txt')
  await writeFile(file, 'x')
  const child = await holdOpen(file, 'None')
  setTimeout(() => void release(child), ms).unref()
  const from = performance.now()
  const said = await rm(run, { recursive: true, force: true, ...(maxRetries > 0 ? { maxRetries } : {}) }).then(() => 'removed', (err: NodeJS.ErrnoException) => `${err.code} ${err.syscall}`)
  console.log(`PLANT held ${ms} ms, maxRetries ${maxRetries}: ${said} after ${Math.round(performance.now() - from)} ms`)
  await release(child)
}
process.exit(0)
