import { describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Call, Prepared } from '../api/policy-jobs.ts'
import { createGate } from '../backend/policy/gate/gate.ts'
import { createHistory } from '../backend/providers/history/history.ts'
import { createLuoshu } from '../backend/providers/luoshu/luoshu.ts'
import { joinedCore, atClass4 } from './joined-core.ts'
import { CORE_ANSWER, LONG_TEST_BODY } from './waits.ts'

type Reply = { ok?: boolean, result?: { commit?: string | null, text?: string }, refusal?: { code: string } }

// The joined core over a real boot with the gate, the luoshu and history as they ship and a folder plugin for each
// grant list given. Around history's provider: what happens before a commit of the paths named is performed
async function world(folders: Record<string, Capability[]>) {
  const luoshu = createLuoshu({ settleMs: 50 })
  const history = createHistory()
  const before = new Map<string, () => Promise<void>>()
  const provider = {
    prepare: history.provider.prepare,
    release: history.provider.release,
    perform: async (call: Call, prepared: Prepared) => {
      const hook = call.action === 'history.commit' ? before.get(JSON.stringify((call.args as { paths: string[] }).paths)) : undefined
      await hook?.()
      return history.provider.perform(call, prepared)
    },
  }
  // History as the core holds it around that provider, started on the data folder as the plugins manager starts
  const modules = { gate: createGate(), luoshu, history: { ...history, provider } }
  const { runtime } = await joinedCore({
    // The grant risk classifier off, so no item of a class 4 plugin asks at first use
    switches: { off: ['grant-risk-classifier'] },
    plugins: atClass4(folders),
    wire: { modules, debug: () => {} },
    ready: true,
    close: () => {
      luoshu.close()
      history.close()
    },
    retryRemove: true,
  })
  const ask = async (id: string, action: string, args: unknown) => (await runtime.half(id).ask(action, args, CORE_ANSWER)) as Reply | null
  return { ask, before }
}

const notGranted = { ok: false, refusal: { code: 'not-granted' } }

// Windows and macOS read two cases of one name as one file
describe.runIf(process.platform === 'win32' || process.platform === 'darwin')('a commit of a note another plugin makes under another case of its last name while the commit waits', () => {
  it('stores none of the other plugin\'s note under the path the gate allowed', async () => {
    const { ask, before } = await world({
      alpha: [{ type: 'luoshu.write', paths: ['r*/**'] }, { type: 'luoshu.read', paths: ['r*/**'] }] as Capability[],
      beta: [
        { type: 'history', access: 'commit', paths: ['r*/n.md'] },
        { type: 'history', access: 'read', paths: ['r*/n.md'] },
      ] as Capability[],
    })
    for (let i = 0; i < 5; i++) {
      expect((await ask('alpha', 'luoshu.write', { path: `r${i}/seed.md`, text: 'seed' }))?.ok).toBe(true)
      // alpha's note lands between the gate's answer on beta's commit and the commit's read of the note
      before.set(JSON.stringify([`r${i}/n.md`]), async () => {
        expect((await ask('alpha', 'luoshu.write', { path: `r${i}/N.md`, text: `ALPHA NOTE ${i}` }))?.ok).toBe(true)
      })
      const made = await ask('beta', 'history.commit', { paths: [`r${i}/n.md`], message: `beta r${i}` })
      expect(made).toMatchObject(notGranted)
      // Once alpha's note has moved on, beta's spelling names its own path again and holds nothing of alpha's
      expect((await ask('alpha', 'luoshu.move', { from: `r${i}/N.md`, to: `r${i}/kept.md` }))?.ok).toBe(true)
      expect(await ask('beta', 'history.log', { path: `r${i}/n.md` })).toMatchObject({ ok: true, result: { commits: [] } })
    }
  }, LONG_TEST_BODY)
})
