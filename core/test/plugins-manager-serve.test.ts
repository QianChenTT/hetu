import { afterEach, describe, expect, it } from 'vitest'
import type { Caller } from '../api/envelope.ts'
import { cleanup, harness } from './plugins-manager-fakes.ts'
import { TEST_BODY } from './waits.ts'

afterEach(cleanup)

const call = (caller: Caller, action: string, args?: unknown) => ({ callId: 'c1', caller, root: caller, action, args, deadline: Date.now() + TEST_BODY })
const http: Caller = { kind: 'plugin', id: 'mcp-http-handler', half: 'host', incarnation: 1 }

// core.* is the plugins manager's alone, the caller's own name and the door's refusals among it
describe('the plugins manager\'s core actions', () => {
  it('answers core.self with the caller its way in named', async () => {
    const { pluginsManager } = await harness()
    expect(await pluginsManager.serve(call(http, 'core.self'))).toEqual(http)
  })

  it('writes core.refused as mcp-http-handler.refused through recording, coalesced by reason with the count as its weight', async () => {
    const { pluginsManager, link } = await harness()
    expect(await pluginsManager.serve(call(http, 'core.refused', { reason: 'host', count: 3 }))).toBeNull()
    expect(link.coalesces).toEqual([{ event: 'mcp-http-handler.refused', fields: { reason: 'host', countedBy: 'plugin' }, weight: 3 }])
  })

  // The floor's schema refuses the argument before it gets here, so this is the core's own answer if one ever did
  it('says itself that the plugin counted, whatever an argument of that name says', async () => {
    const { pluginsManager, link } = await harness()
    await pluginsManager.serve(call(http, 'core.refused', { reason: 'host', count: 3, countedBy: 'core' }))
    expect(link.coalesces.map(({ fields }) => fields)).toEqual([{ reason: 'host', countedBy: 'plugin' }])
  })
})
