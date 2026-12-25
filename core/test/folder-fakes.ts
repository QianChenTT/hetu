import { vi } from 'vitest'
import { type Draft, draftKey, LIST } from '../frontend/editor/drafts.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import type { ClosedTab, Editors, NoteNotice } from '../frontend/editor/note-types.ts'
import { Notes } from '../frontend/editor/notes.ts'
import { NotesFolder } from '../frontend/editor/notes-folder.ts'
import { EditorStore } from '../frontend/editor/store.ts'
import { type Answer, fakeCore, type Sent } from './editor-fakes.ts'

// The editor's notes on two notes folders, over a core that refuses a window what the real one does

export const refuse = (code: string): Answer => ({ ok: false, refusal: { code } })
export const ok = (result: unknown = null): Answer => ({ ok: true, result })
export type Folder = Record<string, string>

// The window's page on two folders, Work picked. A call of a held action waits until its release
export function made(options: { work?: Folder, school?: Folder, space?: Map<string, unknown>, start?: boolean, at?: 'work' | 'school' } = {}) {
  const folders: Record<'work' | 'school', Map<string, string>> = {
    work: new Map(Object.entries(options.work ?? { 'todo.md': 'same' })), school: new Map(Object.entries(options.school ?? { 'todo.md': 'same' })),
  }
  const at = { folder: options.at ?? 'work', owes: false }
  const ids = { work: 'id-work', school: 'id-school' } as Record<string, string | null>
  const space = options.space ?? new Map<string, unknown>()
  const locked = new Set<string>()
  const held = new Map<string, (() => void)[]>()
  const files = () => folders[at.folder]
  // The floor's refusal, then what the core answers, both as the call comes, which a held one does at its release
  const asked = (action: string, answer: (args: Record<string, string>, sent: Sent) => Answer) => async (args: unknown, sent: Sent): Promise<Answer> => {
    const waiting = held.get(action)
    if (waiting !== undefined) await new Promise<void>(resolve => waiting.push(resolve))
    return at.owes && /^(luoshu|lock)\./.test(action) ? refuse('unavailable') : answer(args as Record<string, string>, sent)
  }
  const answers: Record<string, (args: Record<string, string>, sent: Sent) => Answer> = {
    'events.subscribe': () => ok({ standing: [] }),
    'luoshu.read': ({ path }) => (files().has(path!) ? ok({ text: files().get(path!), version: `v-${files().get(path!)}`, path }) : refuse('not-found')),
    'luoshu.write': ({ path, text, baseVersion }) => {
      if (locked.has(path!)) return refuse('locked')
      if (`v-${files().get(path!)}` !== baseVersion) return refuse('stale')
      files().set(path!, text!)
      return ok({ version: `v-${text}` })
    },
    'lock.clear': () => {
      locked.clear()
      return ok()
    },
    'storage.get': ({ key }) => ok(space.get(key!) ?? null),
    'storage.set': ({ key, value }) => {
      space.set(key!, value)
      return ok()
    },
    'storage.delete': ({ key }) => {
      space.delete(key!)
      return ok()
    },
    'core.notesClosed': () => ok(),
    'core.folderId': () => {
      at.owes = false
      return ok({ id: ids[at.folder] })
    },
    'editor.draftsKept': () => ok(),
  }
  const core = fakeCore(Object.fromEntries(Object.entries(answers).map(([action, answer]) => [action, asked(action, answer)])))
  const link = new CoreLink(core.bridge)
  link.start()
  const texts = new Map<string, string>()
  const composing = new Set<string>()
  const editors: Editors = {
    create: (instance, text) => void texts.set(instance, text),
    text: instance => texts.get(instance) ?? '',
    composing: instance => (texts.has(instance) ? composing.has(instance) : null),
    replace: (instance, text) => void (texts.has(instance) && texts.set(instance, text)),
    destroy: instance => void texts.delete(instance),
    moved: () => {},
  }
  const told: NoteNotice[] = []
  // What the window shows of them
  const store = new EditorStore(() => null)
  const notes = new Notes(link, editors, (notice, over) => {
    told.push(notice)
    store.setNotice(notice, over)
  }, () => 1000, notice => store.dropNotice(notice.instance, notice))
  const page = { current: null as string | null, closed: [] as string[][], arrived: [] as boolean[], shown: [] as (string | undefined)[] }
  const folder = new NotesFolder(link, notes, {
    current: () => page.current,
    closed: tabs => {
      page.closed.push(tabs.map(tab => tab.path))
      if (tabs.some(tab => tab.instance === page.current)) page.current = null
    },
    arrived: same => void page.arrived.push(same),
    reopen: async (tabs: readonly ClosedTab[], current, still) => {
      if (!still()) return
      const again = await notes.openAgain(tabs)
      page.shown.push(current === null ? undefined : notes.opened.get(again.get(current) ?? '')?.path)
      await notes.reopen(() => {})
    },
  })
  const started = options.start === false ? null : folder.start()
  notes.start()
  const say = (pick: number, state: string) => core.hears({ v: 1, kind: 'event', topic: 'core.folderLeaving', pick, state })
  // The folder is another one from here on, which the core says only after
  const swap = (to: 'work' | 'school' = 'school') => {
    at.folder = to
    at.owes = true
  }
  return {
    core, link, notes, folder, store, page, texts, told, folders, space, locked, at, ids, composing, started, say, swap, answers,
    type: (instance: string, text: string) => {
      texts.set(instance, text)
      notes.changed(instance)
    },
    hold: (action: string) => void held.set(action, []),
    waiting: (action: string) => held.get(action)?.length ?? 0,
    release: (action: string) => {
      const going = held.get(action) ?? []
      held.delete(action)
      for (const go of going) go()
    },
    paths: () => [...notes.opened.values()].map(note => note.path),
    // Every text a draft holds, wherever it is kept
    kept: () => [...space].filter(([key]) => /^(draft|offer)/.test(key)).flatMap(([, value]) => value as Draft | Draft[]).map(draft => draft.text).sort(),
    draft: async (path: string, folder = 'id-work') => space.get(await draftKey({ folder, path })) as { text: string, edits: string[] } | undefined,
    // The actions called, in their order, those that say something of a note or of the folder
    order: (from = 0) => core.sent.slice(from).filter(sent => sent.kind === 'call' && /^(luoshu\.(read|write)|lock\.|core\.)/.test(sent.action!)).map(sent => sent.action),
    closedSent: (pick: number) => core.calls('core.notesClosed').some(sent => (sent.args as { pick: number }).pick === pick),
  }
}

// A storage space with these drafts kept and listed in their folders
export async function spaceOf(...drafts: (Pick<Draft, 'folder' | 'path' | 'text'> & Partial<Draft>)[]): Promise<Map<string, unknown>> {
  const space = new Map<string, unknown>([[LIST, drafts.map(({ folder, path }) => [folder, path])]])
  for (const draft of drafts) space.set(await draftKey(draft), { base: 'v-same', at: 1, edits: [], ...draft })
  return space
}

// The hashes under way. They settle outside the faked timers, on threads that a busy machine runs late and in any order
const hashing = new Set<Promise<unknown>>()
const digest = crypto.subtle.digest.bind(crypto.subtle)
crypto.subtle.digest = (algorithm, data) => {
  const hash = digest(algorithm, data)
  hashing.add(hash)
  void hash.finally(() => hashing.delete(hash))
  return hash
}

// Everything under way that waits on no timer and no held call ends, each turn once no hash is left
export const flush = async () => {
  for (let turn = 0; turn < 40; turn++) {
    await settled(1)
    await vi.advanceTimersByTimeAsync(0)
  }
}

// What waits on hashes alone goes on, for a test that moves the clock itself
export const settled = async (turns = 4) => {
  for (let turn = 0; turn < turns; turn++) {
    await Promise.all(hashing)
    await new Promise(resolve => setImmediate(resolve))
  }
}

// The page with one call to storage at a time, each answered after its time
export function slowed(w: ReturnType<typeof made>, ms: number) {
  let last: Promise<unknown> = Promise.resolve()
  const pace = { ms }
  for (const action of ['storage.get', 'storage.set', 'storage.delete']) {
    const answer = w.core.answers[action]!
    w.core.answers[action] = (args, sent) => {
      const reply = last.then(async () => {
        if (pace.ms > 0) await new Promise(resolve => setTimeout(resolve, pace.ms))
        return answer(args, sent)
      })
      last = reply
      return reply
    }
  }
  return {
    ...w,
    // One reply's time
    pass: async (n = 1) => {
      for (let k = 0; k < n; k++) {
        await settled()
        await vi.advanceTimersByTimeAsync(ms)
      }
      await settled()
    },
    // The rest answered at once
    rush: async () => {
      pace.ms = 0
      for (let n = 0; n < 6; n++) {
        await vi.advanceTimersByTimeAsync(250)
        await flush()
      }
    },
    // hetu moves the note, which the window hears of at the end it left too when gone waits for that
    move: async (from: string, to: string, gone?: () => Promise<void>) => {
      const files = w.folders[w.at.folder]
      files.set(to, files.get(from)!)
      files.delete(from)
      if (gone !== undefined) {
        w.core.event('luoshu.changed', from)
        await gone()
      }
      w.core.event('luoshu.changed', to, { from })
    },
  }
}
