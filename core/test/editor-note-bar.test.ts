import { describe, expect, it } from 'vitest'
import { reasonCodes, refusalCodes } from '../api/envelope.ts'
import { noteBar, openFailedText, refusalText } from '../frontend/editor/note-bar.ts'

const at = { instance: 'n1', path: 'a.md' }

describe('the note bar', () => {
  // The refusal names no holder, so neither does the bar, whatever else the notice carried
  it('says a locked note is held with no word of who and offers Take over in one click', () => {
    const bar = { text: 'This note is locked, so it wasn\'t saved. Your text is kept as a draft. Take over frees it and saves', actions: ['take-over', 'dismiss'] }
    expect(noteBar({ kind: 'locked', ...at })).toEqual(bar)
    expect(noteBar({ kind: 'locked', ...at, holder: 'claude-code#2', reason: 'client#1' } as never)).toEqual(bar)
  })

  it('keeps what it said of a draft, a stale save, an outside change and a refusal', () => {
    const when = new Date(5000).toLocaleString()
    expect(noteBar({ kind: 'draft', ...at, at: 5000, changedSince: true })).toEqual({
      text: `A draft of this note from ${when} is kept, made before the note last changed`, actions: ['restore', 'discard'],
    })
    expect(noteBar({ kind: 'draft', ...at, at: 5000, changedSince: false }).text).toBe(`A draft of this note from ${when} is kept`)
    expect(noteBar({ kind: 'stale', ...at })).toEqual({
      text: 'This note changed outside hetu since it was opened, so it wasn\'t saved. Your text is kept as a draft', actions: ['reload'],
    })
    expect(noteBar({ kind: 'outside', ...at })).toEqual({
      text: 'This note changed outside hetu while it has unsaved text. Reload keeps your text as a draft', actions: ['reload', 'keep-mine'],
    })
    expect(noteBar({ kind: 'refused', ...at, code: 'failed' })).toEqual({ text: 'hetu refused: failed', actions: ['dismiss'] })
  })

  // Told once an outside save held through a composition: nothing of the tab is unsaved, so no draft is promised
  it('says an outside change of a clean note while the human typed, with Reload taking the new text and no draft', () => {
    expect(noteBar({ kind: 'outside', ...at, clean: true })).toEqual({
      text: 'This note changed outside hetu while you were typing. Reload takes the new text, Keep mine keeps yours', actions: ['reload', 'keep-mine'],
    })
  })

  it('says a note hetu moved or removed can no longer be saved from its tab, and whether its text is kept', () => {
    expect(noteBar({ kind: 'gone', ...at, kept: true })).toEqual({
      text: 'This note was moved or deleted, so this tab can\'t save it. Your text is kept as a draft', actions: ['dismiss'],
    })
    expect(noteBar({ kind: 'gone', ...at, kept: false })).toEqual({
      text: 'This note was moved or deleted, so this tab can\'t save it', actions: ['dismiss'],
    })
    expect(noteBar({ kind: 'gone', ...at, kept: false, unkept: true })).toEqual({
      text: 'This note was moved or deleted, so this tab can\'t save it. Your text couldn\'t be kept as a draft. Copy it before you close hetu', actions: ['dismiss'],
    })
  })

  it('says a draft offered on a tab whose note went with the note moved or deleted', () => {
    const when = new Date(5000).toLocaleString()
    expect(noteBar({ kind: 'draft', ...at, at: 5000, changedSince: true, gone: true })).toEqual({
      text: `This note was moved or deleted, so this tab can't save it. A draft of it from ${when} is kept`, actions: ['restore', 'discard'],
    })
  })

  it('says a draft storage refused is not kept, whatever tab offers it, and never of when the note changed', () => {
    const when = new Date(5000).toLocaleString()
    const unkept = `from ${when} couldn't be kept. Restore it and copy it before you close hetu`
    const draft = { kind: 'draft', ...at, at: 5000, changedSince: true, unkept: true } as const
    expect(noteBar(draft)).toEqual({ text: `A draft of this note ${unkept}`, actions: ['restore', 'discard'] })
    expect(noteBar({ ...draft, gone: true }).text).toBe(`This note was moved or deleted, so this tab can't save it. A draft of it ${unkept}`)
    expect(noteBar({ ...draft, gone: true, left: true }).text).toBe(`This tab was open when you picked another notes folder, so it can't save its note. A draft of it ${unkept}`)
  })

  it('says a draft offered after an answered one is another', () => {
    const when = new Date(5000).toLocaleString()
    expect(noteBar({ kind: 'draft', ...at, at: 5000, changedSince: true, another: true }).text).toBe(`Another draft of this note from ${when} is kept, made before the note last changed`)
    expect(noteBar({ kind: 'draft', ...at, at: 5000, changedSince: true, another: true, gone: true }).text)
      .toBe(`This note was moved or deleted, so this tab can't save it. Another draft of it from ${when} is kept`)
  })

  it('says why a note couldn\'t be opened, naming it in quotes as it was typed or picked', () => {
    expect(openFailedText('Inbox/gone.md', 'not-found')).toBe('"Inbox/gone.md" couldn\'t be opened, no note is there')
    expect(openFailedText('a.md', 'failed', 'too-large')).toBe('"a.md" couldn\'t be opened, it is past the size hetu takes')
    expect(openFailedText('a.md', 'failed')).toBe('"a.md" couldn\'t be opened, hetu couldn\'t read it')
    expect(openFailedText('a.md', 'folder-leaving')).toBe('"a.md" couldn\'t be opened, another notes folder is being picked. Open it again in a moment')
    expect(openFailedText('a.md', 'unavailable')).toBe('"a.md" couldn\'t be opened, the notes folder can\'t be reached')
    // A name that would end its quotes early or turn the text after it around is escaped
    expect(openFailedText('a" b\u202e.md', 'not-found')).toBe('"a\\" b\\u202e.md" couldn\'t be opened, no note is there')
  })

  it('never says a raw code for a failed open, one it doesn\'t know included', () => {
    const known = openFailedText('a.md', 'failed')
    for (const code of [...refusalCodes, 'ENOENT', 'constructor', '__proto__']) {
      for (const reason of [undefined, ...reasonCodes]) {
        const text = openFailedText('a.md', code, reason)
        expect(text, code).toMatch(/^"a\.md" couldn't be opened, [a-z]/)
        for (const raw of ['ENOENT', 'constructor', '__proto__', ...refusalCodes.filter(each => each.includes('-')), ...reasonCodes.filter(each => each.includes('-'))]) expect(text).not.toContain(raw)
      }
    }
    expect(openFailedText('a.md', 'ENOENT')).toBe(known)
    expect(openFailedText('a.md', 'constructor')).toBe(known)
  })

  it('says what a refusal means to the human', () => {
    expect(refusalText('invalid', 'too-large')).toBe('This note is past the size hetu takes, so it can\'t be saved or kept as a draft')
    expect(refusalText('unavailable')).toBe('No notes folder is picked, so nothing can be saved')
    expect(refusalText('folder-leaving')).toBe('Another notes folder is being picked, so nothing can be saved now')
    expect(refusalText('throttled')).toBe('hetu is busy, so not every note is listed yet. Open this again in a moment')
    expect(refusalText('failed', 'quota')).toBe('hetu refused: failed (quota)')
  })
})
