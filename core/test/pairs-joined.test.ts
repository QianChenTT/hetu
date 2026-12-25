import { mkdir, rename, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { Capability } from '../api/capabilities.ts'
import type { Call, Prepared } from '../api/policy-jobs.ts'
import { createGate } from '../backend/policy/gate/gate.ts'
import { createLuoshu } from '../backend/providers/luoshu/luoshu.ts'
import { joinedCore } from './joined-core.ts'
import { luoshuModule } from './modules-fakes.ts'
import {
  DOOR_CODE, filesFor, workerManifest, type Half, type Message,
} from './plugins-manager-fakes.ts'
import { pollUntil } from './poll-until.ts'
import { CORE_ANSWER } from './waits.ts'

const everything: Capability = { type: 'luoshu.read', paths: ['**'] }

// The joined core over a real boot with the real gate and luoshu. mcp-http-handler is the door whose utility half the
// test drives as the root of each chain, naming a field on its calls. mcp is a plugin-folder plugin approved unsigned
// by its hash, a worker the test answers for, holding door.handle and read on everything. With the gate on, the pair of the handler and client-1 is given
// read on inbox through mcp's ask and the human's Confirm, as is client-3 on inbox. client-2 holds nothing
async function joined(gate: 'on' | 'off') {
  const mcpGrant: Capability[] = [{ type: 'door.handle' }, everything, { type: 'plugin.call', targets: ['artifacts'] }]
  const luoshu = createLuoshu()
  // Runs once before the next perform, as another program acting on the folder between prepare and perform
  const hooks: { before: (() => Promise<void>) | null } = { before: null }
  const provider = {
    prepare: luoshu.provider.prepare,
    release: luoshu.provider.release,
    perform: async (call: Call, prepared: Prepared) => {
      const hook = hooks.before
      hooks.before = null
      await hook?.()
      return luoshu.provider.perform(call, prepared)
    },
  }
  // Both plugins unsigned, so writeApproved allows each by its hash
  const { pluginsManager, runtime, folder } = await joinedCore({
    switches: gate === 'off' ? { off: ['gate'] } : {},
    door: DOOR_CODE,
    plugins: {
      mcp: { files: filesFor(workerManifest('mcp', { capabilities: mcpGrant })), entry: { granted: mcpGrant } },
      artifacts: {
        files: filesFor(workerManifest('artifacts', { capabilities: [everything], provides: { actions: { query: {} } } })),
        entry: { granted: [everything] },
      },
    },
    fill: async ({ folder }) => {
      await mkdir(path.join(folder, 'inbox'), { recursive: true })
      await mkdir(path.join(folder, 'private'), { recursive: true })
      await writeFile(path.join(folder, 'inbox', 'a.md'), 'inbox text')
      await writeFile(path.join(folder, 'private', 'b.md'), 'SECRET')
      // A link in inbox that leads into private. A junction, which Windows makes with no admin rights
      await symlink(path.join(folder, 'private'), path.join(folder, 'inbox', 'link'), 'junction')
    },
    wire: { modules: { gate: createGate(), luoshu: luoshuModule(provider, luoshu.role) } },
    close: () => luoshu.close(),
  })
  const door = runtime.half('mcp-http-handler', 1, 'utility')
  const mcpHalf = runtime.half('mcp')
  if (gate === 'on') {
    // Each pair's items asked for by mcp under the handler's call and confirmed, as the human would
    for (const [field, paths] of [['client-1', ['inbox/**']], ['client-3', ['inbox/**', 'INBOX/**']]] as const) {
      const { parent } = await request(door, mcpHalf, field)
      await ask(mcpHalf, 'core.identityAsk', { capabilities: [{ type: 'luoshu.read', paths }] }, { parent })
      await pluginsManager.confirm(pluginsManager.pending()[0].id, {})
    }
  }
  return { pluginsManager, runtime, folder, hooks, door, mcp: mcpHalf, artifacts: runtime.half('artifacts') }
}

// A folder renamed under the luoshu's watch, which can hold it open for a moment on Windows
async function renamed(from: string, to: string): Promise<void> {
  for (let wait = 10; ; wait *= 2) {
    try {
      return await rename(from, to)
    } catch (err) {
      if (!['EPERM', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '') || wait > 1280) throw err
      await new Promise(resolve => setTimeout(resolve, wait))
    }
  }
}

let next = 1

// A call from a half with the envelope fields given and its reply
async function ask(half: Half, action: string, args: unknown, extra: object = {}): Promise<Message> {
  const id = 5000 + next++
  half.send({ v: 1, kind: 'call', id, action, args, ...extra })
  const replied = () => half.inbox.find(message => message.kind === 'reply' && message.id === id)
  await pollUntil(() => replied() !== undefined, { timeout: CORE_ANSWER, interval: 5, what: `a reply to ${action}` })
  return replied()!
}

// The door hands mcp, the holder of door.handle, one request on behalf of label and mcp gets it as door.handle, each
// delivery taken once
const taken = new WeakSet<object>()
async function request(door: Half, mcp: Half, label: string) {
  const id = 5000 + next++
  door.send({ v: 1, kind: 'call', id, action: 'door.handle', args: { body: '{}', headers: {} }, onBehalf: label })
  const arrived = () => mcp.inbox.find(message => message.kind === 'call' && message.action === 'door.handle' && message.onBehalf === label && !taken.has(message))
  await pollUntil(() => arrived() !== undefined, { timeout: CORE_ANSWER, interval: 5, what: 'door.handle arriving' })
  const got = arrived()!
  taken.add(got)
  return { parent: got.callId as string }
}

const outcome = (reply: Message) => (reply.ok === true ? (reply.result as { text: string }).text : (reply.refusal as { code: string }).code)

describe('pairs through the joined core', () => {
  it('lets client-1 read inside its pair\'s item and refuses it the private note and a link into it, with the gate on', async () => {
    const { pluginsManager, door, mcp } = await joined('on')
    expect(pluginsManager.plugin('mcp')).toMatchObject({ state: 'ready' })
    const { parent } = await request(door, mcp, 'client-1')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, { parent }))).toBe('inbox text')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'private/b.md' }, { parent }))).toBe('not-granted')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/link/b.md' }, { parent }))).toBe('not-granted')
    // The listing for client-1 names the note inbox holds alone
    const listed = await ask(mcp, 'luoshu.list', {}, { parent })
    expect((listed.result as { paths: string[] }).paths).toEqual(['inbox/a.md'])
  })

  it('lets client-2 with no item read nothing and mcp with no parent read on its own grant, with the gate on', async () => {
    const { door, mcp } = await joined('on')
    const { parent } = await request(door, mcp, 'client-2')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, { parent }))).toBe('not-granted')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'private/b.md' }, { parent }))).toBe('not-granted')
    expect((await ask(mcp, 'luoshu.list', {}, { parent })).result).toEqual({ paths: [], next: null })
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }))).toBe('inbox text')
  })

  it('refuses artifacts under client-1\'s call since no pair holds plugin.call, artifacts hearing nothing', async () => {
    const { door, mcp, artifacts } = await joined('on')
    const { parent } = await request(door, mcp, 'client-1')
    expect(outcome(await ask(mcp, 'artifacts.query', { text: 'SECRET' }, { parent }))).toBe('not-granted')
    expect(artifacts.inbox.filter(message => message.kind === 'call')).toEqual([])
  })

  it('lets client-2 read inside the items its ask was confirmed for from its next call on and nothing before', async () => {
    const { pluginsManager, door, mcp } = await joined('on')
    const before = await request(door, mcp, 'client-2')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, before))).toBe('not-granted')
    const asked = await ask(mcp, 'core.identityAsk', { capabilities: [{ type: 'luoshu.read', paths: ['inbox/**'] }] }, before)
    expect(asked.result).toEqual({ asked: 'waiting' })
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, before))).toBe('not-granted')
    await pluginsManager.confirm(pluginsManager.pending()[0].id, {})
    const after = await request(door, mcp, 'client-2')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, after))).toBe('inbox text')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'private/b.md' }, after))).toBe('not-granted')
    // The call made before the Confirm, still live, is judged on the grants snapshot now too
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, before))).toBe('inbox text')
  })

  it('refuses client-1\'s next judgement once revoked while its call waits and tells the handler it stays revoked for the run', async () => {
    const { pluginsManager, door, mcp } = await joined('on')
    const { parent } = await request(door, mcp, 'client-1')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, { parent }))).toBe('inbox text')
    const trusted = { kind: 'window', role: 'trusted', n: 1 } as const
    expect(await pluginsManager.request({ kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client-1' }, trusted)).toEqual({ applied: true })
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, { parent }))).toBe('not-granted')
    expect((await ask(door, 'core.identities', { fields: ['client-1', 'client-3'] })).result).toEqual([
      { field: 'client-1', holds: 'revoked' }, { field: 'client-3', holds: 'items' },
    ])
    // A revoked pair asks for nothing again in the run
    expect(outcome(await ask(mcp, 'core.identityAsk', { capabilities: [{ type: 'luoshu.read', paths: ['inbox/**'] }] }, { parent }))).toBe('not-granted')
    expect(outcome(await ask(mcp, 'core.identityAsk', { capabilities: [{ type: 'luoshu.read', paths: ['inbox/**'] }] }, await request(door, mcp, 'client-1')))).toBe('not-granted')
  })

  // The revoke lands while the read is in perform. The router judges the open read again and the gate the next one
  it('ends client-1\'s read still running once revoked, its text never answered, refuses the next one and still serves client-3', async () => {
    const { pluginsManager, door, mcp, hooks } = await joined('on')
    const one = await request(door, mcp, 'client-1')
    const trusted = { kind: 'window', role: 'trusted', n: 1 } as const
    let revoked: unknown
    hooks.before = async () => {
      revoked = await pluginsManager.request({ kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client-1' }, trusted)
    }
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, one))).toBe('stale')
    expect(revoked).toEqual({ applied: true })
    expect(JSON.stringify(mcp.inbox)).not.toContain('inbox text')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, one))).toBe('not-granted')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, await request(door, mcp, 'client-3')))).toBe('inbox text')
  })

  it('lets client-1 reach nothing under the handler\'s next call once revoked and still serves client-3', async () => {
    const { pluginsManager, door, mcp } = await joined('on')
    const trusted = { kind: 'window', role: 'trusted', n: 1 } as const
    await pluginsManager.request({ kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client-1' }, trusted)
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, await request(door, mcp, 'client-1')))).toBe('not-granted')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, await request(door, mcp, 'client-3')))).toBe('inbox text')
  })

  it('lets every call under the handler\'s call for client-1 through with the gate off, as any call', async () => {
    const { door, mcp } = await joined('off')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'private/b.md' }, await request(door, mcp, 'client-1')))).toBe('SECRET')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }))).toBe('inbox text')
  })

  // Both folders hold inbox/a.md, so whatever went on under the old items would read or write the folder picked. The pick
  // lands while client-1's read is on the disk, its text already on its way
  it('ends a pair\'s read under way as another folder is picked, refuses the pair there and takes its ask again', async () => {
    const { pluginsManager, door, mcp, folder, hooks } = await joined('on')
    const school = path.join(path.dirname(folder), 'school')
    await mkdir(path.join(school, 'inbox'), { recursive: true })
    await writeFile(path.join(school, 'inbox', 'a.md'), 'school text')
    const before = await request(door, mcp, 'client-1')
    hooks.before = () => pluginsManager.apply({ kind: 'luoshu.pick', folder: school })
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, before))).toBe('stale')
    // The call the pair's was made under ended, so nothing more goes under it
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, before))).toBe('invalid')
    // Still connected: its next request is delivered and refused with the code that says to ask
    const after = await request(door, mcp, 'client-1')
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, after))).toBe('not-granted')
    expect((await ask(mcp, 'luoshu.list', {}, after)).result).toEqual({ paths: [], next: null })
    expect((await ask(mcp, 'core.identityAsk', { capabilities: [{ type: 'luoshu.read', paths: ['inbox/**'] }] }, after)).result).toEqual({ asked: 'waiting' })
    await pluginsManager.confirm(pluginsManager.pending()[0].id, {})
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, after))).toBe('school text')
  })

  // The luoshu resolves inbox/a.md again once inbox is renamed INBOX after prepare and asks the judge about INBOX/a.md,
  // which the grants snapshot keeps apart from inbox. mcp holds every path, so the pair's items decide
  const caseOnly = process.platform === 'win32' || process.platform === 'darwin'
  it.runIf(caseOnly)('judges a pair\'s read again against the pair\'s items when its folder is renamed in case between prepare and perform', async () => {
    const { door, mcp, folder, hooks } = await joined('on')
    const recase = async () => {
      await renamed(path.join(folder, 'inbox'), path.join(folder, 'inbox-was'))
      await renamed(path.join(folder, 'inbox-was'), path.join(folder, 'INBOX'))
    }
    const one = await request(door, mcp, 'client-1')
    hooks.before = recase
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, { parent: one.parent }))).toBe('not-granted')
    await renamed(path.join(folder, 'INBOX'), path.join(folder, 'inbox-was'))
    await renamed(path.join(folder, 'inbox-was'), path.join(folder, 'inbox'))
    const three = await request(door, mcp, 'client-3')
    hooks.before = recase
    expect(outcome(await ask(mcp, 'luoshu.read', { path: 'inbox/a.md' }, { parent: three.parent }))).toBe('inbox text')
  })
})
