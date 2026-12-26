import '../../frontend/editor/page.ts'
import { CoreLink, type Reply } from '../../frontend/editor/link.ts'

// The editor window's own page with its reads, its saves and its calls about a draft's key held on demand, so a test puts what it
// wants between a save's start, its landing and its end. For the tests alone

type Held = { action: string, let: (refused: boolean) => void }

const holding = new Set<string>()
// The actions refused with nothing sent, held or not
const refusing = new Set<string>()
const held: Held[] = []
// Each of these calls that was answered, with the text it kept or saved
const answered: { action: string, text: string | null }[] = []
const call = CoreLink.prototype.call

CoreLink.prototype.call = async function (this: CoreLink, action, args, options) {
  const { key, value, text } = (args ?? {}) as { key?: unknown, value?: { text?: string }, text?: string }
  const ofDraft = typeof key === 'string' && /^draft[0-9a-f]/.test(key)
  if (!ofDraft && action !== 'luoshu.write' && action !== 'luoshu.read') return call.call(this, action, args, options)
  const refused = refusing.has(action) || holding.has(action) && await new Promise<boolean>(resolve => held.push({ action, let: resolve }))
  const reply: Reply = refused ? { ok: false, refusal: { code: 'failed', reason: 'quota' } } : await call.call(this, action, args, options)
  answered.push({ action, text: value?.text ?? text ?? null })
  return reply
}

;(window as unknown as { heldPage: unknown }).heldPage = {
  hold: (action: string) => void holding.add(action),
  held: () => held.map(each => each.action),
  // Every call held goes on, or is refused with nothing sent, and none is held after. With an action only its own
  release(refused: boolean, action?: string) {
    const going = held.filter(each => action === undefined || each.action === action)
    for (const each of action === undefined ? [...holding] : [action]) holding.delete(each)
    for (const each of going) {
      held.splice(held.indexOf(each), 1)
      each.let(refused)
    }
  },
  refuse: (action: string, on: boolean) => void (on ? refusing.add(action) : refusing.delete(action)),
  answered: () => answered,
}
