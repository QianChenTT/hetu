import type { MessagePortMain } from 'electron'
import { describe, expect, it } from 'vitest'
import { DrawerPorts, withDrawers } from '../backend/runtime/drawer-ports.ts'
import { type Renderer, WorkerRenderer, WorkerRenderers } from '../backend/runtime/workers.ts'

class FakePort {
  closed = false
  close(): void {
    this.closed = true
  }
}

// The hidden renderer as the runtime sees it: what was posted to its page, and the page and the process to drive
class FakeRenderer implements Renderer {
  posted: { channel: string, message: unknown, ports: unknown[] }[] = []
  destroyed = false
  private page: ((message: unknown) => void) | null = null
  private gone: ((reason: string) => void) | null = null

  post(channel: 'hetu:start' | 'hetu:terminate' | 'hetu:limits', message: unknown, ports: MessagePortMain[] = []): void {
    this.posted.push({ channel, message, ports })
  }

  onPage(listener: (message: unknown) => void): void {
    this.page = listener
  }

  onGone(listener: (reason: string) => void): void {
    this.gone = listener
  }

  destroy(): void {
    this.destroyed = true
  }

  says(message: unknown): void {
    this.page?.(message)
  }

  dies(reason: string): void {
    this.gone?.(reason)
  }
}

const LIMITS = { messagesPerSecond: 1000, floodFactor: 10, floodMs: 5000, bytesPerSecond: 100, resultBytes: 1 }

function runtime(endingMs = 1000) {
  const renderers: FakeRenderer[] = []
  const records: { event: string, fields: Record<string, unknown> }[] = []
  const cutoffs: unknown[][] = []
  // What the filter was told of each worker's script, with how many starts its page had been handed by then
  const scripts: unknown[][] = []
  const handed = () => renderers.flatMap(starts).length
  const workers = new WorkerRenderer({
    open: () => {
      const renderer = new FakeRenderer()
      renderers.push(renderer)
      return renderer
    },
    record: (event, fields) => records.push({ event, fields }),
    limits: id => ({ ...LIMITS, resultBytes: id.length }),
    scripts: {
      starting: (id, incarnation, code) => {
        scripts.push(['starting', id, incarnation, String(code), handed()])
        return `mark of ${id} ${incarnation}`
      },
      ended: (id, incarnation) => scripts.push(['ended', id, incarnation]),
    },
    cutoff: (id, incarnation, reason) => cutoffs.push([id, incarnation, reason]),
    endingMs,
  })
  return { workers, renderers, records, cutoffs, scripts }
}

const start = (id = 'search', incarnation = 1) => {
  const port = new FakePort()
  return { start: { id, incarnation, code: Buffer.from(`// ${id}`), port: port as unknown as MessagePortMain, drawer: false }, port }
}

const starts = (renderer: FakeRenderer) => renderer.posted.filter(post => post.channel === 'hetu:start')

describe('the hidden renderer for workers', () => {
  it('opens one renderer and holds starts until its page says ready, then sends each with its mark and port', () => {
    const { workers, renderers } = runtime()
    const first = start('search')
    const second = start('git')
    workers.start(first.start)
    workers.start(second.start)
    expect(renderers).toHaveLength(1)
    expect(starts(renderers[0])).toEqual([])
    renderers[0].says({ kind: 'ready' })
    expect(starts(renderers[0])).toEqual([
      { channel: 'hetu:start', message: { id: 'search', incarnation: 1, code: Buffer.from('// search'), mark: 'mark of search 1', limits: { ...LIMITS, resultBytes: 6 } }, ports: [first.start.port] },
      { channel: 'hetu:start', message: { id: 'git', incarnation: 1, code: Buffer.from('// git'), mark: 'mark of git 1', limits: { ...LIMITS, resultBytes: 3 } }, ports: [second.start.port] },
    ])
  })

  it('ends a running worker through the page and drops a queued one, closing its port', () => {
    const { workers, renderers } = runtime()
    const queued = start('git')
    workers.start(queued.start)
    workers.terminate('git', 1)
    expect(queued.port.closed).toBe(true)
    renderers[0].says({ kind: 'ready' })
    expect(starts(renderers[0])).toEqual([])
    workers.start(start('search').start)
    workers.terminate('search', 1)
    expect(renderers[0].posted.at(-1)).toEqual({ channel: 'hetu:terminate', message: { id: 'search', incarnation: 1 }, ports: [] })
  })

  it('records a renderer gone with the plugins it held and opens a new one for the next start', () => {
    const { workers, renderers, records } = runtime()
    workers.start(start('search').start)
    renderers[0].says({ kind: 'ready' })
    workers.start(start('git').start)
    const queuedBehind = start('files')
    renderers[0].dies('crashed')
    expect(records).toEqual([{ event: 'renderer.gone', fields: { reason: 'crashed', plugins: 'git,search' } }])
    // Its hidden window goes with it, so a run doesn't gather dead windows
    expect(renderers[0].destroyed).toBe(true)
    workers.start(queuedBehind.start)
    expect(renderers).toHaveLength(2)
    expect(starts(renderers[1])).toEqual([])
    renderers[1].says({ kind: 'ready' })
    expect(starts(renderers[1]).map(post => (post.message as { id: string }).id)).toEqual(['files'])
  })

  it('names a plugin ended just before the renderer died, since its port closes first and the plugins manager ends it then', async () => {
    const { workers, renderers, records } = runtime(40)
    workers.start(start('search').start)
    workers.start(start('git').start)
    renderers[0].says({ kind: 'ready' })
    workers.terminate('search', 1)
    renderers[0].dies('crashed')
    expect(records).toEqual([{ event: 'renderer.gone', fields: { reason: 'crashed', plugins: 'git,search' } }])
    workers.start(start('files').start)
    renderers[1].says({ kind: 'ready' })
    workers.terminate('files', 1)
    await new Promise(resolve => setTimeout(resolve, 80))
    renderers[1].dies('crashed')
    expect(records.at(-1)).toEqual({ event: 'renderer.gone', fields: { reason: 'crashed', plugins: '' } })
  })

  it('closes the ports of starts still queued when the renderer dies before its page was ready', () => {
    const { workers, renderers } = runtime()
    const queued = start('search')
    workers.start(queued.start)
    renderers[0].dies('launch-failed')
    expect(queued.port.closed).toBe(true)
  })

  it('ignores anything the page says but ready and a cutoff', () => {
    const { workers, renderers, records, cutoffs } = runtime()
    workers.start(start('search').start)
    renderers[0].says({ kind: 'ready' })
    renderers[0].says({ kind: 'errors', id: 'search', incarnation: 1, count: 3 })
    renderers[0].says({ kind: 'dropped', id: 'search', incarnation: 1, count: 7 })
    renderers[0].says({ kind: 'other' })
    renderers[0].says(null)
    expect(cutoffs).toEqual([])
    expect(records).toEqual([])
  })

  it('sends a plugin\'s limits again to each of its running workers when they change', () => {
    const { workers, renderers } = runtime()
    workers.start(start('search').start)
    workers.start(start('git').start)
    renderers[0].says({ kind: 'ready' })
    workers.limited('search')
    workers.limited('files')
    expect(renderers[0].posted.filter(post => post.channel === 'hetu:limits')).toEqual([
      { channel: 'hetu:limits', message: { id: 'search', incarnation: 1, limits: { ...LIMITS, resultBytes: 6 } }, ports: [] },
    ])
  })

  it('hands a cutoff from the page to the plugins manager once for a running worker and has nothing left to end', () => {
    const { workers, renderers, cutoffs } = runtime()
    workers.start(start('search').start)
    renderers[0].says({ kind: 'ready' })
    renderers[0].says({ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'other' })
    renderers[0].says({ kind: 'cutoff', id: 'git', incarnation: 1, reason: 'flood' })
    expect(cutoffs).toEqual([])
    renderers[0].says({ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'malformed' })
    renderers[0].says({ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'flood' })
    expect(cutoffs).toEqual([['search', 1, 'malformed']])
    workers.terminate('search', 1)
    expect(renderers[0].posted.filter(post => post.channel === 'hetu:terminate')).toEqual([])
  })

  it('hands on a start that failed under the id main started, once, with nothing else the page said (EP-23.24)', () => {
    const { workers, renderers, records, cutoffs, scripts } = runtime()
    workers.start(start('search').start)
    renderers[0].says({ kind: 'ready' })
    renderers[0].says({ kind: 'cutoff', id: 'git', incarnation: 1, reason: 'start-failed' })
    renderers[0].says({ kind: 'cutoff', id: 'search', incarnation: 2, reason: 'start-failed' })
    expect(cutoffs).toEqual([])
    for (let i = 0; i < 100; i++) {
      renderers[0].says({ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'start-failed', count: 7, message: 'the plugin\'s words' })
    }
    expect(cutoffs).toEqual([['search', 1, 'start-failed']])
    expect(records).toEqual([])
    // Its script is let through no more
    expect(scripts.at(-1)).toEqual(['ended', 'search', 1])
    workers.start(start('search', 2).start)
    expect(starts(renderers[0])).toHaveLength(2)
  })

  it('ends the renderer at close and refuses later starts by closing their ports', () => {
    const { workers, renderers } = runtime()
    workers.start(start('search').start)
    workers.close()
    expect(renderers[0].destroyed).toBe(true)
    const late = start('git')
    workers.start(late.start)
    expect(late.port.closed).toBe(true)
    expect(renderers).toHaveLength(1)
  })

  it('closes the ports of starts still queued at close', () => {
    const { workers } = runtime()
    const queued = start('search')
    workers.start(queued.start)
    workers.close()
    expect(queued.port.closed).toBe(true)
  })

  it('posts nothing to its renderer once closed', () => {
    const { workers, renderers } = runtime()
    workers.start(start('search').start)
    renderers[0].says({ kind: 'ready' })
    const before = renderers[0].posted.length
    workers.close()
    workers.limited('search')
    expect(renderers[0].posted).toHaveLength(before)
  })
})

describe('the scripts the request filter lets through', () => {
  it('names a worker\'s script right before its page is handed the start, never while the start waits or for one dropped', () => {
    const { workers, renderers, scripts } = runtime()
    workers.start(start('search').start)
    workers.start(start('git').start)
    workers.terminate('git', 1)
    expect(scripts).toEqual([])
    renderers[0].says({ kind: 'ready' })
    expect(scripts).toEqual([['starting', 'search', 1, '// search', 0]])
    expect(starts(renderers[0])).toHaveLength(1)
  })

  it.each<[string, (parts: ReturnType<typeof runtime>) => void]>([
    ['main ends it', ({ workers }) => workers.terminate('search', 1)],
    ['its page cut it off', ({ renderers }) => renderers[0].says({ kind: 'cutoff', id: 'search', incarnation: 1, reason: 'flood' })],
    ['its renderer died', ({ renderers }) => renderers[0].dies('crashed')],
    ['hetu quits', ({ workers }) => workers.close()],
  ])('ends a worker\'s script once %s', (_name, end) => {
    const parts = runtime()
    parts.workers.start(start('search').start)
    parts.renderers[0].says({ kind: 'ready' })
    parts.scripts.length = 0
    end(parts)
    expect(parts.scripts).toEqual([['ended', 'search', 1]])
  })
})

describe('a renderer per community plugin', () => {
  function routed(idleMs = 20) {
    const made: { group: string, workers: WorkerRenderer, renderers: FakeRenderer[] }[] = []
    const records: { event: string, fields: Record<string, unknown> }[] = []
    const router = new WorkerRenderers(group => {
      const renderers: FakeRenderer[] = []
      const workers = new WorkerRenderer({
        open: () => {
          const renderer = new FakeRenderer()
          renderers.push(renderer)
          return renderer
        },
        record: (event, fields) => records.push({ event, fields }),
        limits: () => LIMITS,
        scripts: { starting: () => '', ended: () => {} },
        cutoff: () => {},
      })
      made.push({ group, workers, renderers })
      return workers
    }, idleMs)
    return { router, made, records }
  }

  const later = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

  it('gives each plugin a renderer of its own, layout and git included', () => {
    const { router, made } = routed()
    for (const id of ['layout', 'git', 'hello', 'notes']) router.start(start(id).start)
    expect(made.map(group => group.group)).toEqual(['layout', 'git', 'hello', 'notes'])
    expect(made.map(group => group.renderers.length)).toEqual([1, 1, 1, 1])
  })

  it('closes a plugin\'s renderer a moment after it holds nothing, layout\'s too', async () => {
    const { router, made } = routed()
    router.start(start('hello').start)
    router.start(start('layout').start)
    for (const group of made) group.renderers[0].says({ kind: 'ready' })
    router.terminate('hello', 1)
    router.terminate('layout', 1)
    expect(made.map(group => group.renderers[0].destroyed)).toEqual([false, false])
    await later(40)
    expect(made.map(group => group.renderers[0].destroyed)).toEqual([true, true])
    // The next start of that plugin opens a new one
    router.start(start('hello', 2).start)
    expect(made.map(group => group.group)).toEqual(['hello', 'layout', 'hello'])
  })

  it('records a renderer that died just as its last plugin ended, since the plugins manager ends the plugin when its port closes', async () => {
    const { router, made, records } = routed()
    router.start(start('hello').start)
    made[0].renderers[0].says({ kind: 'ready' })
    router.terminate('hello', 1)
    made[0].renderers[0].dies('crashed')
    expect(records).toEqual([{ event: 'renderer.gone', fields: { reason: 'crashed', plugins: 'hello' } }])
  })

  it('keeps an emptied renderer that gets a start before it closes', async () => {
    const { router, made } = routed()
    router.start(start('hello').start)
    made[0].renderers[0].says({ kind: 'ready' })
    router.terminate('hello', 1)
    router.start(start('hello', 2).start)
    await later(40)
    expect(made).toHaveLength(1)
    expect(made[0].renderers[0].destroyed).toBe(false)
  })

  it('sends a lowered limit to the plugin\'s own renderer and closes every renderer at the end', () => {
    const { router, made } = routed()
    router.start(start('hello').start)
    router.start(start('search').start)
    for (const group of made) group.renderers[0].says({ kind: 'ready' })
    router.limited('hello')
    expect(made.map(group => group.renderers[0].posted.filter(post => post.channel === 'hetu:limits').length)).toEqual([1, 0])
    router.close()
    expect(made.map(group => group.renderers[0].destroyed)).toEqual([true, true])
  })
})

describe("a worker's port to the drawer", () => {
  it('goes to the renderer running the worker, with the worker named', () => {
    const { workers, renderers } = runtime()
    workers.start(start('search').start)
    renderers[0].says({ kind: 'ready' })
    const port = new FakePort()
    workers.drawer('search', 1, port as unknown as MessagePortMain)
    expect(renderers[0].posted.at(-1)).toEqual({ channel: 'hetu:drawer', message: { id: 'search', incarnation: 1 }, ports: [port] })
  })

  it('waits behind a start still queued and goes right after it', () => {
    const { workers, renderers } = runtime()
    workers.start(start('search').start)
    const port = new FakePort()
    workers.drawer('search', 1, port as unknown as MessagePortMain)
    expect(renderers[0].posted).toEqual([])
    renderers[0].says({ kind: 'ready' })
    expect(renderers[0].posted.map(post => post.channel)).toEqual(['hetu:start', 'hetu:drawer'])
  })

  it('is closed for a worker not running and with a queued start dropped', () => {
    const { workers } = runtime()
    const stray = new FakePort()
    workers.drawer('search', 1, stray as unknown as MessagePortMain)
    expect(stray.closed).toBe(true)
    workers.start(start('git').start)
    const waiting = new FakePort()
    workers.drawer('git', 1, waiting as unknown as MessagePortMain)
    workers.terminate('git', 1)
    expect(waiting.closed).toBe(true)
  })

  it("reaches the worker's group among the renderers, and is closed when there is none", () => {
    const made: ReturnType<typeof runtime>[] = []
    const groups = new WorkerRenderers(() => {
      const one = runtime()
      made.push(one)
      return one.workers
    })
    groups.start(start('alpha').start)
    made[0].renderers[0].says({ kind: 'ready' })
    const port = new FakePort()
    groups.drawer('alpha', 1, port as unknown as MessagePortMain)
    expect(made[0].renderers[0].posted.at(-1)?.channel).toBe('hetu:drawer')
    const none = new FakePort()
    groups.drawer('beta', 1, none as unknown as MessagePortMain)
    expect(none.closed).toBe(true)
  })
})

describe("a worker's drawer port through its whole way", () => {
  it('reaches a worker started while the editor page is loaded, sent right after its start', () => {
    const { workers, renderers } = runtime()
    const drawers = new DrawerPorts<string>({
      channel: () => ({ port1: new FakePort(), port2: new FakePort() }),
      toWorker: (id, incarnation, port) => workers.drawer(id, incarnation, port as MessagePortMain),
      toPage: () => {},
      endInPage: () => {},
    })
    drawers.loaded('page')
    const side = withDrawers(workers, drawers)
    side.start({ ...start('search').start, drawer: true })
    renderers[0].says({ kind: 'ready' })
    expect(renderers[0].posted.map(post => post.channel)).toEqual(['hetu:start', 'hetu:drawer'])
  })

  it('closes a drawer port still waiting when the renderers close', () => {
    const { workers } = runtime()
    workers.start(start('search').start)
    const port = new FakePort()
    workers.drawer('search', 1, port as unknown as MessagePortMain)
    workers.close()
    expect(port.closed).toBe(true)
  })

  it('closes a drawer port still waiting when its renderer is gone', () => {
    const { workers, renderers } = runtime()
    workers.start(start('search').start)
    const port = new FakePort()
    workers.drawer('search', 1, port as unknown as MessagePortMain)
    renderers[0].dies('crashed')
    expect(port.closed).toBe(true)
  })

  it('closes a waiting drawer port a newer one replaces', () => {
    const { workers } = runtime()
    workers.start(start('search').start)
    const first = new FakePort()
    workers.drawer('search', 1, first as unknown as MessagePortMain)
    workers.drawer('search', 1, new FakePort() as unknown as MessagePortMain)
    expect(first.closed).toBe(true)
  })
})
