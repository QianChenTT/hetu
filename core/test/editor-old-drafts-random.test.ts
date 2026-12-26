import { createHash } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { offerKey } from '../frontend/editor/drafts.ts'
import { OLD_LIST } from '../frontend/editor/old-drafts.ts'
import { flush, made, refuse, slowed } from './folder-fakes.ts'

// Steps picked by a seed while the drafts kept before they named a folder move, more than one at once, which
// editor-old-drafts.test.ts takes one by one. Whatever is done, no draft of before is lost and the next start offers each.
// A seed always takes the same steps at the same answers. With the whole key of a note that left its path deleted and its
// drafts of before left behind at a rename, seven of these seeds lose one

const SEEDS = 40
const digest = crypto.subtle.digest

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  // The real one settles on threads, in another order each run
  crypto.subtle.digest = async (_name, data) => new Uint8Array(createHash('sha256').update(data as Uint8Array).digest()).buffer
})
afterEach(() => {
  crypto.subtle.digest = digest
  vi.useRealTimers()
})

const oldKey = (path: string) => `draft${createHash('sha256').update(path).digest('hex').slice(0, 56)}`

// Numbers from 0 up to 1, the same for a seed each time
function numbers(seed: number) {
  let state = seed
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
}

async function run(seed: number, refusals: boolean): Promise<{ steps: string[], lost: string[], hidden: string[] }> {
  const next = numbers(seed * 7919)
  const below = (n: number) => Math.floor(next() * n)
  const one = <T>(from: readonly T[]): T => from[below(from.length)]!
  const steps: string[] = []

  // c.md is a note that is gone and u.md is on no list
  const others = Array.from({ length: 3 + below(6) }, (_, n) => `n${n}.md`)
  const space = new Map<string, unknown>([[OLD_LIST, [...others, 'todo.md', 'b.md', 'c.md']]])
  const drafts = new Set<string>()
  const old = (path: string, kind: string) => {
    drafts.add(`${path} ${kind}`)
    return { path, base: 'v-same', text: `${path} ${kind}`, at: drafts.size, edits: [] }
  }
  for (const path of [...others, 'todo.md', 'b.md', 'c.md', 'u.md']) {
    space.set(oldKey(path), old(path, 'own'))
    if (next() < 0.3) space.set(offerKey(oldKey(path)), [old(path, 'offer')])
  }
  const files = Object.fromEntries([...others, 'todo.md', 'b.md', 'u.md', 'plain.md'].map(path => [path, 'same']))
  const w = slowed(made({ space, work: files }), 250)
  let refused = 0
  for (const action of ['storage.get', 'storage.set', 'storage.delete']) {
    const answer = w.core.answers[action]!
    w.core.answers[action] = (args, sent) => (refused > 0 && refused-- > 0 ? refuse('throttled') : answer(args, sent))
  }

  const work = w.folders.work
  const tabs = () => [...w.notes.opened.values()].filter(note => !note.path.startsWith('n'))
  await w.pass(below(24))
  for (const path of ['todo.md', 'b.md', 'u.md']) if (next() < 0.5) void w.notes.open(path)
  for (let n = 0; n < 40 && tabs().length === 0; n++) await w.pass()
  for (let left = 6 + below(14); left > 0; left--) {
    const act = one(['open', 'type', 'type', 'type', 'restore', 'discard', 'rename', 'rename', 'rename', 'delete', 'save', 'keepAll', 'refuse'])
    const tab = tabs().length > 0 ? one(tabs()) : null
    const path = one([...work.keys()].filter(each => !each.startsWith('n')).concat('todo.md'))
    const to = one(['x.md', 'y.md', 'c.md'])
    steps.push(`${act} ${tab?.instance} ${tab?.path}, ${path} to ${to}`)
    if (act === 'open') void w.notes.open(path).catch(() => {})
    else if (act === 'keepAll') void w.notes.keepAll()
    else if (act === 'refuse' && refusals) refused = 1
    else if (act === 'rename' && work.has(path) && !work.has(to)) void w.move(path, to)
    else if (act === 'delete' && work.delete(path)) w.core.event('luoshu.changed', path)
    else if (tab !== null && (act === 'type' || act === 'save')) {
      // One restored is the tab's own text from here on
      drafts.delete(w.texts.get(tab.instance)!)
      if (act === 'type') w.type(tab.instance, `typed ${left}`)
      else void w.notes.save(tab.instance)
    } else if (tab !== null && tab.draft !== null && (act === 'restore' || act === 'discard')) {
      if (act === 'discard') drafts.delete(tab.draft.text)
      void w.notes[act](tab.instance)
    }
    await w.pass(one([0, 0, 0, 1, 1, 2, 3, 5, 8]))
  }
  refused = 0
  for (let n = 0; n < 2; n++) {
    await w.rush()
    w.core.event('core.security')
  }
  await w.rush()

  const kept = new Set(w.kept())
  const again = made({ space, work: Object.fromEntries(work) })
  await flush()
  const offering = new Set([...again.notes.opened.values()].filter(note => note.draft !== null).map(note => note.path))
  // Nothing looks for those of u.md before it opens
  const holding = [...space].filter(([key]) => /^(draft|offer)/.test(key)).flatMap(([, value]) => value as { path: string }[]).filter(draft => 'folder' in draft || draft.path !== 'u.md').map(draft => draft.path)
  return { steps, lost: [...drafts].filter(text => !kept.has(text)), hidden: [...new Set(holding)].filter(path => !offering.has(path)) }
}

it.each([['no call refused', false], ['calls refused', true]])('no draft of before is lost or left out of the next start by what is done as they move, %s', async (_name, refusals) => {
  for (let seed = 1; seed <= SEEDS; seed++) {
    const { steps, lost, hidden } = await run(seed, refusals)
    expect({ lost, hidden }, `seed ${seed}:\n${steps.join('\n')}`).toEqual({ lost: [], hidden: [] })
  }
})
