import { describe, expect, it } from 'vitest'
import { Editor } from '../sdk/editor.ts'
import { Refused } from '../sdk/refused.ts'
import type { Transport } from '../sdk/transport.ts'

// The worker's end of a port to the drawer: what the plugin sent, and replies and events from the drawer
function drawerPort() {
  const sent: { id: number, verb: string, args: unknown }[] = []
  let listener: ((message: unknown) => void) | null = null
  const transport: Transport = {
    paces: true,
    post: message => void sent.push(message as { id: number, verb: string, args: unknown }),
    listen: next => {
      listener = next
    },
  }
  return {
    transport,
    sent,
    replies: (id: number, result: unknown) => listener?.({ v: 1, kind: 'reply', id, ok: true, result }),
    refuses: (id: number, code: string) => listener?.({ v: 1, kind: 'reply', id, ok: false, refusal: { code } }),
    tells: (event: Record<string, unknown>) => listener?.({ v: 1, kind: 'event', ...event }),
  }
}

describe("the SDK's editor side", () => {
  it('answers unavailable for every call while there is no port to the drawer', async () => {
    const editor = new Editor()
    await expect(editor.read('n1')).rejects.toMatchObject({ code: 'unavailable', action: 'editor.read' })
    await expect(editor.instances()).rejects.toBeInstanceOf(Refused)
  })

  it('sends each call on the port and settles with its reply', async () => {
    const editor = new Editor()
    const port = drawerPort()
    editor.connect(port.transport)
    const reading = editor.read('n1')
    expect(port.sent).toEqual([{ v: 1, kind: 'call', id: 1, verb: 'editor.read', args: { instance: 'n1' } }])
    port.replies(1, { text: 'a', version: 0, selection: [] })
    expect(await reading).toEqual({ text: 'a', version: 0, selection: [] })
    const deco = editor.decorate('n1', 0, 'spell', [{ kind: 'mark', from: 0, to: 1, style: 'error' }])
    expect(port.sent[1]).toMatchObject({ verb: 'editor.decorate', args: { instance: 'n1', version: 0, set: 'spell', marks: [{ kind: 'mark', from: 0, to: 1, style: 'error' }] } })
    port.replies(2, { version: 0 })
    await deco
    const edit = editor.edit('n1', 0, [1, [0, '!']])
    expect(port.sent[2]).toMatchObject({ verb: 'editor.edit', args: { instance: 'n1', version: 0, changes: [1, [0, '!']] } })
    port.replies(3, { version: 1 })
    expect(await edit).toEqual({ version: 1 })
    void editor.edit('n1', 1, [1], { anchor: 1, head: 1 })
    expect(port.sent[3]).toMatchObject({ verb: 'editor.edit', args: { instance: 'n1', version: 1, changes: [1], selection: { anchor: 1, head: 1 } } })
  })

  it('throws a refusal as Refused with its code and the verb', async () => {
    const editor = new Editor()
    const port = drawerPort()
    editor.connect(port.transport)
    const edit = editor.edit('n1', 0, [1])
    port.refuses(1, 'stale')
    await expect(edit).rejects.toMatchObject({ code: 'stale', action: 'editor.edit' })
  })

  it('hands each event to the handlers for its topic', () => {
    const editor = new Editor()
    const port = drawerPort()
    editor.connect(port.transport)
    const heard: unknown[] = []
    editor.on('changed', event => heard.push(['changed', event]))
    editor.on('command', event => heard.push(['command', event]))
    port.tells({ topic: 'editor.changed', instance: 'n1', version: 2, changes: [1, [0, 'x']] })
    port.tells({ topic: 'editor.command', command: 'kill', instance: 'n1' })
    port.tells({ topic: 'editor.opened', instance: 'n2' })
    expect(heard).toEqual([
      ['changed', { v: 1, kind: 'event', topic: 'editor.changed', instance: 'n1', version: 2, changes: [1, [0, 'x']] }],
      ['command', { v: 1, kind: 'event', topic: 'editor.command', command: 'kill', instance: 'n1' }],
    ])
  })

  it('hands a viewport and a command with its selection to their handlers', () => {
    const editor = new Editor()
    const port = drawerPort()
    editor.connect(port.transport)
    const heard: unknown[] = []
    editor.on('viewport', event => heard.push(event))
    editor.on('command', event => heard.push(event.topic === 'editor.command' && event.instance !== null ? event.selection : null))
    port.tells({ topic: 'editor.viewport', instance: 'n1', version: 3, from: 10, to: 900 })
    port.tells({ topic: 'editor.command', command: 'kill', instance: 'n1', version: 3, selection: [{ anchor: 12, head: 12 }] })
    expect(heard).toEqual([
      { v: 1, kind: 'event', topic: 'editor.viewport', instance: 'n1', version: 3, from: 10, to: 900 },
      [{ anchor: 12, head: 12 }],
    ])
  })

  it('asks for the range the editor draws and stops it on the port', async () => {
    const editor = new Editor()
    const port = drawerPort()
    editor.connect(port.transport)
    const asking = editor.viewports(true)
    expect(port.sent).toEqual([{ v: 1, kind: 'call', id: 1, verb: 'editor.viewports', args: { on: true } }])
    port.replies(1, null)
    await asking
    const stopping = editor.viewports(false)
    expect(port.sent[1]).toMatchObject({ verb: 'editor.viewports', args: { on: false } })
    port.replies(2, null)
    await stopping
  })

  it('resolves a bind with no port and sends it once a page connects (EP-46.3)', async () => {
    const editor = new Editor()
    await expect(editor.bind([{ key: 'Mod-k', command: 'kill' }])).resolves.toBeUndefined()
    const port = drawerPort()
    editor.connect(port.transport)
    expect(port.sent.map(call => [call.verb, call.args])).toEqual([['editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] }]])
  })

  it('resolves a bind in flight when a new port comes, and rejects one a connected page refuses (EP-46.3)', async () => {
    const editor = new Editor()
    const first = drawerPort()
    editor.connect(first.transport)
    const flying = editor.bind([{ key: 'Mod-k', command: 'kill' }])
    const next = drawerPort()
    editor.connect(next.transport)
    await expect(flying).resolves.toBeUndefined()
    const refused = editor.bind([{ key: 'Mod-j', command: 'kill' }])
    next.refuses(next.sent.at(-1)!.id, 'not-granted')
    await expect(refused).rejects.toMatchObject({ code: 'not-granted' })
  })

  it('on a new port sends its bindings, key stream and ask for the range again and fails what was in flight on the old one', async () => {
    const editor = new Editor()
    const first = drawerPort()
    editor.connect(first.transport)
    const bound = editor.bind([{ key: 'Mod-k', command: 'kill' }])
    first.replies(1, null)
    await bound
    const streaming = editor.keystream(true)
    first.replies(2, null)
    await streaming
    const asking = editor.viewports(true)
    first.replies(3, null)
    await asking
    const reading = editor.read('n1')
    const next = drawerPort()
    editor.connect(next.transport)
    await expect(reading).rejects.toMatchObject({ code: 'unavailable' })
    expect(next.sent.map(call => [call.verb, call.args])).toEqual([
      ['editor.bind', { bindings: [{ key: 'Mod-k', command: 'kill' }] }],
      ['editor.keystream', { on: true }],
      ['editor.viewports', { on: true }],
    ])
    // A late reply on the old port settles nothing
    first.replies(4, { text: 'late' })
  })

  it('on a new port asks for no range once the plugin stopped them', async () => {
    const editor = new Editor()
    const first = drawerPort()
    editor.connect(first.transport)
    void editor.viewports(true)
    first.replies(1, null)
    void editor.viewports(false)
    first.replies(2, null)
    const next = drawerPort()
    editor.connect(next.transport)
    expect(next.sent).toEqual([])
  })
})
