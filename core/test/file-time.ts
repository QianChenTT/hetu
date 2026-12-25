import { AsyncLocalStorage } from 'node:async_hooks'
import { randomBytes } from 'node:crypto'
import files from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { monitorEventLoopDelay } from 'node:perf_hooks'

// Runs work and tells how long it took and how long the disk alone held its slowest file operation. A disk under load can
// hold one operation for a second, so a test that asks what the code itself waits on leaves that out. Everything else
// stays in ms: many operations, a lock, someone else's call, a backlog in front of Node's file threads and a main thread
// kept busy. The backlog is what a job with no disk in it waits when queued just ahead of the operation, the busy main
// thread the longest the event loop stood still. Only operations work itself starts count, through node:fs/promises and
// the handles it opens

type Slowest = { ms: number }
type Call = (...args: unknown[]) => unknown

const running = new AsyncLocalStorage<Slowest>()

// Only a promise is timed, so a function that answers at once or throws does so as before
function timed(call: Call): Call {
  return function (this: unknown, ...args: unknown[]) {
    const slowest = running.getStore()
    if (slowest === undefined) return call.apply(this, args)
    let started = Number.POSITIVE_INFINITY
    randomBytes(1, () => { started = performance.now() })
    const answer = call.apply(this, args)
    if (!(answer instanceof Promise)) return answer
    return answer.finally(() => { slowest.ms = Math.max(slowest.ms, performance.now() - started) })
  }
}

// Every function of one object timed in place, handed back as a way to undo it
function timeAll(on: object): () => void {
  const held = on as Record<string, unknown>
  const was = Object.getOwnPropertyNames(on).filter(name => name !== 'constructor' && typeof Object.getOwnPropertyDescriptor(on, name)?.value === 'function')
    .map(name => [name, held[name] as Call] as const)
  for (const [name, call] of was) held[name] = timed(call)
  return () => { for (const [name, call] of was) held[name] = call }
}

export async function withDiskTime<T>(work: () => Promise<T>): Promise<{ result: T, ms: number, diskMs: number }> {
  const handle = await files.open(import.meta.filename, 'r')
  await handle.close()
  const undo = [timeAll(Object.getPrototypeOf(handle) as object), timeAll(files)]
  syncBuiltinESMExports()
  const slowest: Slowest = { ms: 0 }
  const loop = monitorEventLoopDelay({ resolution: 1 })
  loop.enable()
  const from = performance.now()
  try {
    const result = await running.run(slowest, work)
    const ms = performance.now() - from
    loop.disable()
    return { result, ms, diskMs: Math.max(0, slowest.ms - loop.max / 1e6) }
  } finally {
    loop.disable()
    for (const back of undo) back()
    syncBuiltinESMExports()
  }
}
