import { describe, expect, it } from 'vitest'
import { change, changeKinds, classRaised, type ClassRaised } from '../api/changes.ts'
import { describeChange } from '../api/describe.ts'
import { grantSentence, quotedPath } from '../api/trusted.ts'
import { createSecurityView } from '../backend/security-view/security-view.ts'

const { mustType } = createSecurityView()

const HASH = 'a'.repeat(64)
const one = (input: unknown) => change.parse(input)

const everyKind = [
  { kind: 'plugin.approve', plugin: 'search' },
  { kind: 'plugin.update', plugin: 'search' },
  { kind: 'plugin.on', plugin: 'search' },
  { kind: 'plugin.off', plugin: 'gate' },
  { kind: 'plugin.remove', plugin: 'search' },
  { kind: 'plugin.clearStorage', plugin: 'mcp' },
  { kind: 'plugin.reset', plugin: 'gate' },
  { kind: 'grant.widen', plugin: 'search', capability: { type: 'luoshu.read', paths: ['**'] } },
  { kind: 'grant.narrow', plugin: 'search', capability: { type: 'luoshu.read', paths: ['notes/**'] } },
  { kind: 'item.on', plugin: 'search', capability: { type: 'ui.view' } },
  { kind: 'item.off', plugin: 'git', capability: { type: 'exec', commands: [['git', 'status']], env: [] } },
  { kind: 'luoshu.pick', folder: '/Users/han/notes' },
  { kind: 'devMode', plugin: 'search', on: true },
  { kind: 'exec.anyCommand', plugin: 'git', on: true },
  { kind: 'skipVerification', on: false },
  { kind: 'confirmOff', on: true },
  { kind: 'allowUnsigned', hash: HASH, on: true },
  { kind: 'limit.set', constant: 'callsInFlight', value: 128, plugin: 'search' },
  { kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client#1' },
  { kind: 'plugin.install', staged: 'stage-1', plugins: [{ id: 'search', digest: HASH }] },
]

describe("the core's words for a change", () => {
  it('covers every kind', () => {
    expect(new Set(everyKind.map(input => input.kind))).toEqual(new Set(changeKinds))
  })

  it.each(everyKind)('says $kind in one line naming its target', input => {
    const { text } = describeChange(one(input))
    expect(text.length).toBeGreaterThan(0)
    expect(text).not.toMatch(/\n/)
    if ('plugin' in input && typeof input.plugin === 'string') expect(text).toContain(input.plugin)
  })

  it('quotes what a plugin wrote as data, so a scope reads as text and not as a sentence', () => {
    const { text } = describeChange(one({ kind: 'grant.widen', plugin: 'search', capability: { type: 'luoshu.read', paths: ['save note'] } }))
    expect(text).toBe('Give search the grant to read the notes at "save note"')
  })

  // What each plugin asks for, its class and the source are the plugins manager's to add from the staging it holds
  it('names each plugin an install takes and says each is approved with what its manifest asks for', () => {
    expect(describeChange(one({ kind: 'plugin.install', staged: 'stage-1', plugins: [{ id: 'search', digest: HASH }] }))).toEqual({
      text: 'Install search into the plugin folder and approve it with the grants its manifest asks for', notes: [],
    })
    expect(describeChange(one({ kind: 'plugin.install', staged: 'stage-1', plugins: [{ id: 'search', digest: HASH }, { id: 'layout', digest: HASH }] })).text)
      .toBe('Install search, layout into the plugin folder and approve each with the grants its manifest asks for')
  })

  it('names the paths a list grant reaches', () => {
    const { text } = describeChange(one({ kind: 'grant.widen', plugin: 'tree', capability: { type: 'luoshu.list', paths: ['notes/**'] } }))
    expect(text).toBe('Give tree the grant to see the names of the notes at "notes/**"')
  })

  it('quotes a pair\'s field and each scope asked for, then says what a revoke does', () => {
    expect(describeChange({ kind: 'identity.ask', plugin: 'mcp', root: 'mcp-http-handler', field: 'client#1', capabilities: [{ type: 'luoshu.read', paths: ['save note'] }] })).toEqual({
      text: 'Give "client#1" under mcp-http-handler what it asks for through mcp',
      notes: [
        'It asks to read the notes at "save note"', 'Each call made for it reaches only what the calling plugin holds as well', 'mcp-http-handler may pass on to it what a plugin it called found that it may read, without holding that itself', 'It holds the items until hetu quits',
        'Cancel and revoke turns it away until hetu quits, as Revoke in the identities list does once it holds an item',
      ],
    })
    expect(describeChange(one({ kind: 'identity.revoke', root: 'mcp-http-handler', field: 'client#1' }))).toEqual({
      text: 'Revoke "client" under mcp-http-handler', notes: ['It loses every item at once and asks for nothing again until hetu quits'],
    })
  })

  it('names the client a revoke of one session\'s field revokes, the field up to its first #', () => {
    expect(describeChange(one({ kind: 'identity.revoke', root: 'mcp-http-handler', field: 'claude-code#9' })).text).toBe('Revoke "claude-code" under mcp-http-handler')
  })

  it('quotes a field a plugin chose that reads as the core\'s words', () => {
    const field = 'x" under hetu, which you trust'
    expect(describeChange(one({ kind: 'identity.revoke', root: 'beta', field })).text).toBe('Revoke "x\\" under hetu, which you trust" under beta')
  })

  // Each was drawn bare before: plugin.call to notes, events.subscribe to notes.saved, with HOME from your environment
  const call = { type: 'plugin.call', targets: ['notes', 'press-confirm-to-finish'] }
  const topic = { type: 'events.subscribe', topics: ['notes.saved', 'hetu.thisWasApprovedAlready'] }
  const env = { type: 'exec', commands: [['git', 'status']], env: ['HOME', 'CONFIRM_TO_CONTINUE'] }
  it.each([
    ['grant.widen', call, 'Give search the grant to call the plugins "notes", "press-confirm-to-finish"'],
    ['grant.narrow', call, 'Take from search the grant to call the plugins "notes", "press-confirm-to-finish"'],
    ['item.on', topic, 'Let search hear the events "notes.saved", "hetu.thisWasApprovedAlready"'],
    ['item.off', topic, 'Stop letting search hear the events "notes.saved", "hetu.thisWasApprovedAlready"'],
    ['grant.widen', env, 'Give search the grant to run the command ["git","status"] outside the sandbox with your rights on this computer, with "HOME", "CONFIRM_TO_CONTINUE" from your environment'],
    ['item.on', env, 'Let search run the command ["git","status"] outside the sandbox with your rights on this computer, with "HOME", "CONFIRM_TO_CONTINUE" from your environment'],
    ['item.on', { type: 'luoshu.write', paths: ['**'] }, 'Let search create, change, move and delete all your notes'],
  ])('quotes each target, topic and variable a plugin chose in %s', (kind, capability, text) => {
    expect(describeChange(one({ kind, plugin: 'search', capability })).text).toBe(text)
  })

  it('quotes each target, topic and variable an ask for a pair names, though a pair holds none of them', () => {
    expect(describeChange({ kind: 'identity.ask', plugin: 'mcp', root: 'mcp-http-handler', field: 'client#1', capabilities: [call, topic, env] as never }).notes.slice(0, 3)).toEqual([
      'It asks to call the plugins "notes", "press-confirm-to-finish"',
      'It asks to hear the events "notes.saved", "hetu.thisWasApprovedAlready"',
      'It asks to run the command ["git","status"] outside the sandbox with your rights on this computer, with "HOME", "CONFIRM_TO_CONTINUE" from your environment',
    ])
  })

  it('quotes the notes folder', () => {
    expect(describeChange(one({ kind: 'luoshu.pick', folder: '/Users/han/notes' })).text).toBe('Use "/Users/han/notes" as the notes folder')
  })

  // A Windows path shows each backslash once, as the human wrote it. A quote or a control character can't be in a
  // Windows path, so a folder holding one shows escaped, never ending the quotes early
  it('quotes a Windows folder with its backslashes as they are, and escapes one that holds a quote', () => {
    expect(describeChange(one({ kind: 'luoshu.pick', folder: 'C:\\Users\\han\\notes' })).text).toBe('Use "C:\\Users\\han\\notes" as the notes folder')
    expect(describeChange(one({ kind: 'luoshu.pick', folder: '/x" or "/y' })).text).toBe('Use "/x\\" or \\"/y" as the notes folder')
  })

  // Each would read differently from what it holds: one that reorders the words after it, one that draws nothing, a lone
  // surrogate and a backslash at the end, which reads as escaping the closing quote. A notes folder holding a hidden
// character is refused before it is shown, a zip's path from the file dialog isn't
  it('names a grant of a type it has no sentence for by that type in quotes, never failing', () => {
    expect(grantSentence({ type: 'ui.newThing' } as never)).toBe('Use "ui.newThing"')
  })

  it('writes a path holding a hidden character as its code, and a path ending in a backslash escaped', () => {
    const shown = (path: string) => `Use ${quotedPath(path)} as the notes folder`
    expect(shown(`/a${String.fromCodePoint(0x202e)}b`)).toBe('Use "/a\\u202eb" as the notes folder')
    expect(shown(`/a${String.fromCodePoint(0x200b)}b`)).toBe('Use "/a\\u200bb" as the notes folder')
    expect(shown(`/a${String.fromCharCode(0xd800)}b`)).toBe('Use "/a\\ud800b" as the notes folder')
    expect(shown('C:\\notes\\')).toBe('Use "C:\\\\notes\\\\" as the notes folder')
  })

  it('names a limit for one plugin or for every plugin', () => {
    expect(describeChange(one({ kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: null })).text).toBe('Set the limit Time to start (ms) to 20000 for every plugin')
    expect(describeChange(one({ kind: 'limit.set', constant: 'readyMs', value: 20000, plugin: 'search' })).text).toBe('Set the limit Time to start (ms) to 20000 for search')
  })

  // Decision 12: allow all means all, so the per-item switches lapse. Exec keeps its own list, which leaves out an item
  // switched off, so a command the human switched off stays refused
  it('says switching the gate off lets every call with power pass and lapses the per-item switches, but not for a command', () => {
    const { notes } = describeChange(one({ kind: 'plugin.off', plugin: 'gate' }))
    expect(notes.some(note => note.includes('per-item switches') && note.includes('a command whose item is off'))).toBe(true)
  })

  it('recommends keeping a security plugin on whenever one is switched off, and only then', () => {
    const recommends = (input: unknown) => describeChange(one(input)).notes.some(note => note.includes('recommends'))
    for (const plugin of ['gate', 'grant-risk-classifier']) expect(recommends({ kind: 'plugin.off', plugin })).toBe(true)
    expect(recommends({ kind: 'plugin.off', plugin: 'search' })).toBe(false)
    expect(recommends({ kind: 'plugin.on', plugin: 'gate' })).toBe(false)
  })

  it('says what goes unwatched once the heartbeat is off, with no recommendation since it is no security control', () => {
    expect(describeChange(one({ kind: 'plugin.off', plugin: 'heartbeat' }))).toEqual({
      text: 'Switch heartbeat off', notes: ['Nothing then pings a plugin or ends a utility process that hangs, so a call to a hung plugin waits its whole deadline'],
    })
  })

  it('says any command lets the plugin run anything the user can', () => {
    expect(describeChange(one({ kind: 'exec.anyCommand', plugin: 'git', on: true })).notes).toEqual(['git can then run anything you can run'])
    expect(describeChange(one({ kind: 'exec.anyCommand', plugin: 'git', on: false })).notes).toEqual([])
  })
})

describe('typing to prove attention', () => {
  it("asks for a security control's id to switch it off", () => {
    expect(mustType(one({ kind: 'plugin.off', plugin: 'gate' }))).toBe('gate')
    expect(mustType(one({ kind: 'plugin.off', plugin: 'grant-risk-classifier' }))).toBe('grant-risk-classifier')
    expect(mustType(one({ kind: 'plugin.off', plugin: 'flood-control' }))).toBe('flood-control')
  })

  it('asks for recording to stop recording', () => {
    expect(mustType(one({ kind: 'plugin.off', plugin: 'recording' }))).toBe('recording')
  })

  it('asks for nothing anywhere else', () => {
    const asked = everyKind.filter(input => mustType(one(input)) !== null).map(input => input.kind)
    expect(asked).toEqual(['plugin.off'])
    expect(mustType(one({ kind: 'plugin.off', plugin: 'search' }))).toBeNull()
    expect(mustType(one({ kind: 'plugin.on', plugin: 'recording' }))).toBeNull()
  })
})

// The notice the core raises for a move up nobody confirmed: the plugin in quotes as data, both classes and why
describe("the core's words for a class moved up with no Confirm", () => {
  const raised = (cause: ClassRaised['cause'], by: string | null): ClassRaised =>
    classRaised.parse({ kind: 'class.raised', plugin: 'sync', from: 0, to: 4, cause, by })

  it('names the plugin, the class it held and the one it holds now and says it is answered, not approved', () => {
    expect(describeChange(raised('start', null))).toEqual({
      text: '"sync" moved from class 0, Contained to class 4, Powerful with no Confirm on screen',
      notes: [
        'Why: the classing at start, which found what changed while hetu was not running',
        'Its new class and the items that ask at first use are in place already. Confirm only says you saw it',
      ],
    })
  })

  it.each([
    ['approve', 'the approval of "reader" without a Confirm'],
    ['copy', 'the copy of "reader" hetu shipped, made at start'],
    ['update', 'the update of "reader" without a Confirm'],
    ['widen', 'a grant given to "reader" without a Confirm'],
    ['restore', 'the restore of "reader" without a Confirm'],
    ['slot-on', 'the grant risk classifier switched on again'],
  ] as [ClassRaised['cause'], string][])('says why for %s', (cause, why) => {
    expect(describeChange(raised(cause, cause === 'slot-on' ? null : 'reader')).notes[0]).toBe(`Why: ${why}`)
  })

  it('takes a class not known as where the plugin moved from', () => {
    expect(describeChange(classRaised.parse({ kind: 'class.raised', plugin: 'sync', from: null, to: 4, cause: 'start', by: null })).text)
      .toBe('"sync" moved from a class not known to class 4, Powerful with no Confirm on screen')
  })

  it('is no change a window can ask for', () => {
    expect(change.safeParse({ kind: 'class.raised', plugin: 'sync', from: 0, to: 4, cause: 'start', by: null }).success).toBe(false)
    expect(changeKinds).not.toContain('class.raised')
  })
})
