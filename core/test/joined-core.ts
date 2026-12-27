import { mkdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { onTestFinished } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Caller } from '../api/envelope.ts'
import { boot, type Booted } from '../backend/boot/boot.ts'
import { defaultSwitches, StateStore, type Plugin, type Switches } from '../backend/boot/state.ts'
import { wireCore, type WireOptions } from '../backend/wire.ts'
import { FakeRuntime, filesFor, pressed, type Pressed, tempBase, until, workerManifest, writeApproved, writeDoor, writeFolder, type Files } from './plugins-manager-fakes.ts'

export type CoreDirs = { base: string, installDir: string, dataDir: string, folder: string, store: StateStore }
export type Core = ReturnType<typeof wireCore> & { pluginsManager: Pressed } & CoreDirs & { booted: Booted, runtime: FakeRuntime }
type Folders = Record<string, { files: Files, entry?: Partial<Plugin> }>

// Worker folder plugins approved at class 4, each with the grants given
export const atClass4 = (grants: Record<string, Capability[]>): Folders => Object.fromEntries(Object.entries(grants).map(([id, granted]) =>
  [id, { files: filesFor(workerManifest(id, { capabilities: granted })), entry: { granted, class: 4 as const } }]))

// The joined core over a real boot: a temp install and data folder, the switches, the notes folder picked, the approved
// folder plugins, the door's code when one is handed, the fake runtime and the core modules as they ship unless wire
// hands others. It is torn down once the running test ends, after its afterEach hooks
export async function joinedCore(options: {
  switches?: Partial<Omit<Switches, 'off'>> & { off?: readonly string[] }
  // The notes folder picked: left out, an empty one in the temp folder. null picks none
  picked?: string | null
  plugins?: Folders
  door?: string
  // Runs on the folders once the switches, notes folder and plugins are written, before boot reads them
  fill?: (dirs: CoreDirs) => Promise<void>
  booted?: (booted: Booted) => void
  behave?: FakeRuntime['behave']
  wire?: Partial<WireOptions>
  // false leaves the plugins manager for the test to start
  start?: boolean
  // Waits for every plugin of plugins to be ready
  ready?: boolean
  // Closes what the test made itself, first in the teardown
  close?: () => void
  // Stops the core in place of the teardown's own shutdown and release
  quit?: (core: Core) => Promise<unknown>
  // Runs before the temp folder is removed
  beforeRemove?: () => Promise<void>
  retryRemove?: boolean
} = {}): Promise<Core> {
  const base = await tempBase()
  const installDir = path.join(base, 'install')
  const dataDir = path.join(base, 'data')
  const folder = options.picked ?? path.join(base, 'notes')
  await mkdir(installDir, { recursive: true })
  if (options.picked === undefined) await mkdir(folder, { recursive: true })
  const doorFile = options.door === undefined ? null : await writeDoor(installDir, options.door)
  const store = new StateStore(dataDir)
  await store.writeSwitches({ ...defaultSwitches(), ...options.switches })
  if (options.picked !== null) await store.writeLuoshu({ folder })
  for (const [id, { files, entry }] of Object.entries(options.plugins ?? {})) {
    const root = path.join(dataDir, 'plugins', id)
    await writeFolder(root, files)
    await writeApproved(store, id, root, entry)
  }
  const dirs: CoreDirs = { base, installDir, dataDir, folder, store }
  await options.fill?.(dirs)
  const booted = await boot({ packaged: false, installDir, env: { HETU_DATA_DIR: dataDir }, platform: process.platform })
  options.booted?.(booted)
  const runtime = new FakeRuntime()
  runtime.behave = options.behave ?? {}
  const wired = wireCore({ booted, installDir, doorFile, runtime, confirmDelayMs: 0, ...options.wire })
  const core: Core = { ...wired, pluginsManager: pressed(wired.pluginsManager), ...dirs, booted, runtime }
  const { pluginsManager, router, recording } = core
  const closePorts = () => {
    for (const port of runtime.ports) port.close()
  }
  onTestFinished(async () => {
    options.close?.()
    if (options.quit !== undefined) {
      await options.quit(core)
      closePorts()
    } else {
      await pluginsManager.shutdown().catch(() => {})
      // Quit's order: close writes its last counts and starts a drain, which must land before the lock goes. Windows
      // also won't remove a folder a write is still filling
      router.close()
      await recording.flush()
      closePorts()
      await booted.release()
    }
    await options.beforeRemove?.()
    await rm(base, { recursive: true, force: true, ...(options.retryRemove === true ? { maxRetries: 5, retryDelay: 100 } : {}) })
  })
  if (options.start === false) return core
  await pluginsManager.start()
  await pluginsManager.settled()
  if (options.ready === true) {
    for (const id of Object.keys(options.plugins ?? {})) await until(() => pluginsManager.plugin(id)?.state === 'ready')
  }
  return core
}

export type Reply = { id?: number, ok?: boolean, result?: unknown, refusal?: { code: string } }

// The editor window's way into a router: ask sends a call and answers its reply the moment the router sends it
export function editorWindow(router: Core['router']) {
  const editor: Caller = { kind: 'window', role: 'editor', n: 1 }
  const waiting = new Map<number, (reply: Reply) => void>()
  const receive = router.window<string>(sender => (sender === 'editor' ? editor : null))
  let next = 1
  const ask = (action: string, args?: unknown) => new Promise<Reply>(resolve => {
    const id = next++
    waiting.set(id, resolve)
    receive('editor', { v: 1, kind: 'call', id, action, args }, message => {
      const reply = message as Reply
      if (typeof reply.id !== 'number') return
      waiting.get(reply.id)?.(reply)
      waiting.delete(reply.id)
    })
  })
  return { ask, receive }
}
