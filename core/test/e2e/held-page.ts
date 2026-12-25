import '../../frontend/editor/page.ts'
import { CoreLink, type Reply } from '../../frontend/editor/link.ts'

// The editor window's own page with its calls about a draft's key held on demand, so a test puts what it wants between a
// save landing and its end. For the tests alone

type Held = { action: string, let: (refused: boolean) => void }

const holding = new Set<string>()
const held: Held[] = []
// Each call about a draft's key that was answered, with the text it kept
const answered: { action: string, text: string | null }[] = []
const call = CoreLink.prototype.call

CoreLink.prototype.call = async function (this: CoreLink, action, args, options) {
  const { key, value } = (args ?? {}) as { key?: unknown, value?: { text?: string } }
  if (typeof key !== 'string' || !/^draft[0-9a-f]/.test(key)) return call.call(this, action, args, options)
  const refused = holding.has(action) && await new Promise<boolean>(resolve => held.push({ action, let: resolve }))
  const reply: Reply = refused ? { ok: false, refusal: { code: 'failed', reason: 'quota' } } : await call.call(this, action, args, options)
  answered.push({ action, text: value?.text ?? null })
  return reply
}

;(window as unknown as { heldPage: unknown }).heldPage = {
  hold: (action: string) => void holding.add(action),
  held: () => held.map(each => each.action),
  // Every call held goes on, or is refused with nothing sent, and none is held after
  release(refused: boolean) {
    holding.clear()
    for (const each of held.splice(0)) each.let(refused)
  },
  answered: () => answered,
}
