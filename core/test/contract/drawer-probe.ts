import { API_VERSION } from '../../api/manifest.ts'
import type { Enter } from '../../api/ui.ts'
import { definePlugin } from '../../sdk/plugin.ts'

// The test plugin the drawer's cases drive, its worker the same code under the fake core and bundled into the driven
// build. It lists the notes at the top and in own/, reads only own/ and reads through ui.read the notes the human
// opened, so a note outside own/ reaches it only once the human opened it, and one in no folder it lists never. Its frame draws a pad to press in and talks through @hetu/sdk/frame
// as a shipped plugin's frame does

export const probeManifest = {
  id: 'probe', name: 'Probe', version: '1.0.0', api: `^${API_VERSION}`,
  entries: { worker: 'worker.js', frames: { pad: 'pad.html' } },
  views: { pad: { title: 'Probe', kind: 'view', frame: 'pad' }, finder: { title: 'Finder', kind: 'view', opens: { key: 'Mod-p', focus: 'query' } } },
  capabilities: [
    { type: 'ui.view' },
    { type: 'luoshu.list', paths: ['*.md', 'own/**'] },
    { type: 'luoshu.read', paths: ['own/**'] },
    { type: 'ui.read', paths: ['**'] },
    { type: 'ui.decoration' },
    { type: 'ui.command' },
  ],
}

// The probe's worker again, reading notes through ui.read alone, so it reaches only the notes the human opened
export const watcherManifest = {
  id: 'watcher', name: 'Watcher', version: '1.0.0', api: `^${API_VERSION}`, entries: { worker: 'worker.js' }, capabilities: [{ type: 'ui.read', paths: ['**'] }],
}

// The frame's page, its style from its own file as the frame's policy takes it
export const padPage = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="pad.css"></head><body><div id="pad">pad</div><script src="pad.js"></script></body></html>'
export const padStyle = 'html, body { margin: 0; height: 100% } #pad { height: 100%; min-height: 120px }'

// The finder's rows by id, each carrying its note
export const finderRows = { 'row-c': 'c.md', 'row-z': 'z.md', 'row-x': 'hidden/x.md' }

export type ProbeLink = { id: string, from: number, to: number }

// What a case asks of the worker, each answered through its own port
export type Ask =
  | { op: 'open', path: string }
  | { op: 'paths' }
  | { op: 'instances' }
  // The note's links, a click on one of them opening each path with editor.open
  | { op: 'link', path: string, links: ProbeLink[], opens: string[] }
  // The note's task marks, its changes heard from then on
  | { op: 'task', path: string, ranges: [number, number][] }
  // The note's table marks
  | { op: 'table', path: string, ranges: [number, number][] }
  // The note's image marks
  | { op: 'image', path: string, ranges: [number, number][] }
  | { op: 'read', path: string }
  | { op: 'post', data: unknown }
  // The view the shortcut opens, drawn with its input or closed by the plugin. With enter it draws a row for each note in
  // finderRows too, Enter in the input standing for the one named. submit is what enter becomes, in a draw the worker
  // makes the moment it hears Enter
  | { op: 'finder', does: 'draw' | 'close', enter?: Enter, submit?: Enter }
  | { op: 'heard' }
// opens is what each editor.open a link click or a frame's post set off answered, null or the code it was refused with
// finder is what the view the shortcut opens was told and box each event of its input with the text it held
export type Heard = { finder: string[], box: string[], opened: number, views: string[], messages: unknown[], links: string[], opens: (string | null)[], changes: unknown[] }

// A refusal as its code, so both sides answer plain data
const asked = async (run: () => Promise<unknown>) => {
  try {
    return await run()
  } catch (err) {
    return { refused: (err as { code?: string }).code ?? 'failed' }
  }
}

export function probe(expose: (ask: (ask: Ask) => Promise<unknown>) => void) {
  return definePlugin({
    start(ctx) {
      const heard: Heard = { finder: [], box: [], opened: 0, views: [], messages: [], links: [], opens: [], changes: [] }
      let follows: string[] = []
      ctx.editor.on('opened', () => void heard.opened++)
      let finder = ''
      let onSubmit: Enter | undefined
      const drawFinder = (enter?: Enter) => ctx.ui.views.draw(finder, {
        kind: 'box', id: 'root', children: [
          { kind: 'input', id: 'query', value: '', ...(enter === undefined ? {} : { enter }) },
          ...(enter === undefined ? [] : Object.entries(finderRows).map(([id, value]) => ({ kind: 'button' as const, id, text: value, drag: { type: 'note' as const, value } }))),
        ],
      })
      ctx.ui.on('view.event', event => {
        if (event.instance !== finder || event.node !== 'query') return
        heard.box.push(`${event.type} ${String(event.value)}`)
        if (event.type === 'submit' && onSubmit !== undefined) void drawFinder(onSubmit)
      })
      ctx.ui.on('view.opened', event => {
        if (event.view === 'finder') finder = event.instance
        else heard.views.push(event.instance)
      })
      for (const topic of ['view.shown', 'view.hidden'] as const) {
        ctx.ui.on(topic, event => {
          if (event.instance === finder && heard.finder.at(-1) !== topic) heard.finder.push(topic)
        })
      }
      const opening = (path: string) => ctx.editor.open(path).then(() => null, (err: { code?: string }) => err.code ?? 'failed').then(code => void heard.opens.push(code))
      // A frame's post naming a note to open is answered, once opened, with what the frame is to open next
      ctx.ui.on('view.message', async event => {
        heard.messages.push(event.data)
        const { open, next } = (event.data ?? {}) as { open?: unknown, next?: unknown }
        if (typeof open !== 'string') return
        await opening(open)
        await ctx.ui.views.post(event.instance, { next })
      })
      ctx.editor.on('link', event => {
        heard.links.push((event as { id: string }).id)
        for (const path of follows) void opening(path)
      })
      ctx.editor.on('changed', event => void heard.changes.push((event as { changes: unknown }).changes))
      const instanceOf = async (path: string) => (await ctx.editor.instances()).find(each => each.path === path)?.instance
      expose(ask => asked(async () => {
        switch (ask.op) {
          case 'open': return await ctx.editor.open(ask.path) ?? null
          case 'paths': return (await ctx.editor.instances()).map(each => each.path).sort()
          case 'instances': return (await ctx.editor.instances()).map(({ instance, path }) => ({ instance, path }))
          case 'link': {
            follows = ask.opens
            const { version } = await ctx.editor.read((await instanceOf(ask.path))!)
            return await ctx.editor.decorate((await instanceOf(ask.path))!, version, 'links', ask.links.map(each => ({ kind: 'link', ...each }))) ?? null
          }
          case 'task':
          case 'table':
          case 'image': {
            const { version } = await ctx.editor.read((await instanceOf(ask.path))!)
            return await ctx.editor.decorate((await instanceOf(ask.path))!, version, 'drawn', ask.ranges.map(([from, to]) => ({ kind: ask.op, from, to }))) ?? null
          }
          case 'read': {
            const instance = await instanceOf(ask.path)
            return instance === undefined ? null : (await ctx.editor.read(instance)).text
          }
          case 'post': return await ctx.ui.views.post(heard.views[0]!, ask.data) ?? null
          case 'finder':
            if (ask.does === 'close') return await ctx.ui.views.close(finder) ?? null
            onSubmit = ask.submit
            return await drawFinder(ask.enter) ?? null
          case 'heard': return structuredClone(heard)
        }
      }))
    },
  })
}

// In the driven build's worker, where a test reaches it through the workers page
export default probe(ask => {
  (globalThis as unknown as { probeWorker: unknown }).probeWorker = { ask }
})
