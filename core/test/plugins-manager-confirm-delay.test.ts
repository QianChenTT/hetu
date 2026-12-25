import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Caller } from '../api/envelope.ts'
import type { Call } from '../api/policy-jobs.ts'
import { FIRST_IN_LINE_MS } from '../api/trusted.ts'
import { defaultSwitches, StateStore } from '../backend/boot/state.ts'
import { allowAll, cleanup, DOOR_CODE, entryFor, filesFor, harness, hashOf, pressOn, workerManifest } from './plugins-manager-fakes.ts'
import { TEST_BODY } from './waits.ts'

afterEach(cleanup)

const read: Capability = { type: 'luoshu.read', paths: ['**'] }
const door: Caller = { kind: 'plugin', id: 'mcp-http-handler', half: 'host', incarnation: 1 }
const asked = { client: 'claude-code', name: null, redirect: null, field: 'claude-code#1' }
const code = (work: Promise<unknown>) => work.then(() => null, (err: { code?: string }) => err.code ?? String(err))

describe('how long a request is seen before its Confirm counts', () => {
  it('refuses a Confirm until its press had the request in view for FIRST_IN_LINE_MS, with no delay named (D-878)', async () => {
    const clock = { now: 1000 }
    const made = await harness({
      door: DOOR_CODE,
      folder: { mcp: filesFor(workerManifest('mcp', { capabilities: [read] })) },
      entries: { mcp: root => entryFor(root, { signer: null, granted: [read], class: 1 }) },
      before: async ({ dataDir }) => {
        await new StateStore(dataDir).writeSwitches({ ...defaultSwitches(), allowUnsigned: [await hashOf(path.join(dataDir, 'plugins', 'mcp'))] })
      },
      modules: { gate: allowAll() },
      // The harness names a delay of 0 unless told otherwise, so the default is asked for by leaving it undefined
      pluginsManager: { clock: () => clock.now, confirmDelayMs: undefined },
    })
    await made.pluginsManager.start()
    await made.pluginsManager.serve({ callId: 'call-1', caller: door, action: 'core.consentAsk', args: asked, deadline: Date.now() + TEST_BODY, root: door } as Call)
    const id = made.pluginsManager.pending()[0]!.id
    // By the clock it waited long enough, which says nothing of what the press saw
    clock.now += 2 * FIRST_IN_LINE_MS
    expect(await code(made.pluginsManager.confirm(id, { press: pressOn(id, { seenMs: FIRST_IN_LINE_MS - 1 }) }))).toBe('throttled')
    expect(await code(made.pluginsManager.confirm(id, { press: pressOn(id, { seenMs: FIRST_IN_LINE_MS }) }))).toBeNull()
  })
})
