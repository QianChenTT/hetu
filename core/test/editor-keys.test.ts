import { describe, expect, it } from 'vitest'
import { coreKeyOf } from '../api/keys.ts'
import { editorKeys } from '../frontend/editor/editor.ts'
import { keyName, normalKey } from '../api/keys.ts'

const press = (key: string, mods: { ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean } = {}) =>
  ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods })

describe('naming a key', () => {
  it('names Ctrl as Mod off macOS and Cmd as Mod on it, then Alt and Shift, with a letter in lower case', () => {
    expect(keyName(press('K', { ctrlKey: true, shiftKey: true }), false)).toBe('Mod-Shift-k')
    expect(keyName(press('k', { metaKey: true }), true)).toBe('Mod-k')
    expect(keyName(press('/', { ctrlKey: true }), false)).toBe('Mod-/')
    expect(keyName(press('ArrowUp', { altKey: true }), false)).toBe('Alt-ArrowUp')
    expect(keyName(press('a'), false)).toBe('a')
  })

  it('keeps Ctrl apart on macOS and Meta apart off it', () => {
    expect(keyName(press('k', { ctrlKey: true }), true)).toBe('Ctrl-k')
    expect(keyName(press('k', { metaKey: true }), false)).toBe('Meta-k')
  })

  it('names a lone modifier as nothing', () => {
    expect(keyName(press('Shift', { shiftKey: true }), false)).toBe(null)
    expect(keyName(press('Control', { ctrlKey: true }), false)).toBe(null)
  })
})

describe('a key a binding names', () => {
  it('comes to the same name in any order, Ctrl read as Mod off macOS', () => {
    expect(normalKey('Shift-Mod-K', false)).toBe('Mod-Shift-k')
    expect(normalKey('Ctrl-k', false)).toBe('Mod-k')
    expect(normalKey('Alt-Mod-/', false)).toBe('Mod-Alt-/')
    expect(normalKey('Ctrl-k', true)).toBe('Ctrl-k')
    expect(normalKey('Mod--', false)).toBe('Mod--')
  })
})

describe('the core keys', () => {
  const at = (key: string, code: string, mods: { ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean } = {}) =>
    ({ ...press(key, mods), code })

  it('takes Mod with /, S and Q on a US layout, and leaves Mod with P to a plugin', () => {
    expect(coreKeyOf(at('/', 'Slash', { ctrlKey: true }), false)).toBe('raw')
    expect(coreKeyOf(at('p', 'KeyP', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('s', 'KeyS', { ctrlKey: true }), false)).toBe('save')
    expect(coreKeyOf(at('q', 'KeyQ', { metaKey: true }), true)).toBe('quit')
  })

  it('takes them by the physical key on a layout whose letters are not Latin', () => {
    expect(coreKeyOf(at('ы', 'KeyS', { ctrlKey: true }), false)).toBe('save')
    expect(coreKeyOf(at('й', 'KeyQ', { ctrlKey: true }), false)).toBe('quit')
  })

  it('keeps Quit on the physical Q of a Greek and a Bulgarian layout, which type punctuation there, and only there', () => {
    expect(coreKeyOf(at(';', 'KeyQ', { ctrlKey: true }), false)).toBe('quit')
    expect(coreKeyOf(at(',', 'KeyQ', { ctrlKey: true }), false)).toBe('quit')
    expect(coreKeyOf(at(';', 'Semicolon', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at(',', 'KeyW', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at(';', 'KeyS', { ctrlKey: true }), false)).toBeNull()
  })

  it('takes the raw view by the physical Slash where a layout types punctuation there, as Russian and German do', () => {
    expect(coreKeyOf(at('.', 'Slash', { ctrlKey: true }), false)).toBe('raw')
    expect(coreKeyOf(at('-', 'Slash', { ctrlKey: true }), false)).toBe('raw')
  })

  it('takes Save and Quit with Caps Lock on', () => {
    expect(coreKeyOf(at('S', 'KeyS', { ctrlKey: true }), false)).toBe('save')
    expect(coreKeyOf(at('Q', 'KeyQ', { ctrlKey: true }), false)).toBe('quit')
  })

  it('takes Quit and Save by the character an AZERTY layout types, on both platforms', () => {
    expect(coreKeyOf(at('a', 'KeyQ', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('a', 'KeyQ', { metaKey: true }), true)).toBeNull()
    expect(coreKeyOf(at('q', 'KeyA', { ctrlKey: true }), false)).toBe('quit')
    expect(coreKeyOf(at('q', 'KeyA', { metaKey: true }), true)).toBe('quit')
  })

  it('takes them by the character a Dvorak layout types, punctuation on a letter key included', () => {
    expect(coreKeyOf(at("'", 'KeyQ', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('o', 'KeyS', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('q', 'KeyX', { ctrlKey: true }), false)).toBe('quit')
    expect(coreKeyOf(at('s', 'Semicolon', { ctrlKey: true }), false)).toBe('save')
  })

  it('leaves Dvorak its undo on the physical Slash and takes the raw view where it types /', () => {
    expect(coreKeyOf(at('z', 'Slash', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('/', 'BracketLeft', { ctrlKey: true }), false)).toBe('raw')
  })

  it('counts a Latin letter with an accent as the character typed', () => {
    expect(coreKeyOf(at('é', 'KeyQ', { ctrlKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('ś', 'KeyS', { ctrlKey: true }), false)).toBeNull()
  })

  it('takes them by the physical key while an input method holds the key', () => {
    expect(coreKeyOf(at('Process', 'KeyS', { ctrlKey: true }), false)).toBe('save')
    expect(coreKeyOf(at('Process', 'KeyQ', { ctrlKey: true }), false)).toBe('quit')
  })

  it('takes Arrange where the layout types \\, on both platforms, whichever key that is', () => {
    expect(coreKeyOf(at('\\', 'Backslash', { ctrlKey: true }), false)).toBe('arrange')
    expect(coreKeyOf(at('\\', 'Backslash', { metaKey: true }), true)).toBe('arrange')
    // A British and a Brazilian layout, an Italian one and a Japanese one
    for (const code of ['IntlBackslash', 'Backquote', 'IntlRo']) expect(coreKeyOf(at('\\', code, { ctrlKey: true }), false), code).toBe('arrange')
  })

  // German and British, French, Swedish, Swiss, Canadian French, Turkish, a Russian one on macOS, then an input method
  it.each(['#', '*', "'", '$', '<', ',', 'ё', 'Process', 'Dead'])('takes Arrange by the physical Backslash where it types %s', key => {
    expect(coreKeyOf(at(key, 'Backslash', { ctrlKey: true }), false)).toBe('arrange')
    expect(coreKeyOf(at(key, 'Quote', { ctrlKey: true }), false)).toBeNull()
  })

  it('leaves the physical Backslash to the letter, digit or bracket a layout types there, and / to the raw view', () => {
    for (const key of ['z', '7', 'ç', 'ù', '[', ']']) expect(coreKeyOf(at(key, 'Backslash', { ctrlKey: true }), false), key).toBeNull()
    expect(coreKeyOf(at('/', 'Backslash', { ctrlKey: true }), false)).toBe('raw')
  })

  it('takes no Arrange with Shift, with Alt, as AltGr and Option type \\, or with no Mod', () => {
    expect(coreKeyOf(at('|', 'Backslash', { ctrlKey: true, shiftKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('\\', 'Backslash', { ctrlKey: true, altKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('\\', 'Minus', { ctrlKey: true, altKey: true }), false)).toBeNull()
    expect(coreKeyOf(at('\\', 'Digit7', { metaKey: true, altKey: true, shiftKey: true }), true)).toBeNull()
    expect(coreKeyOf(at('\\', 'Backslash'), false)).toBeNull()
    expect(coreKeyOf(at('\\', 'Backslash', { ctrlKey: true }), true)).toBeNull()
  })

  it('takes the raw view where / needs Shift, as Ctrl+Shift+7 on a German layout', () => {
    expect(coreKeyOf(at('/', 'Digit7', { ctrlKey: true, shiftKey: true }), false)).toBe('raw')
  })

  it('leaves Mod with Shift on P, S and Q, Alt chords and keys without Mod to the editor and plugins', () => {
    expect(coreKeyOf(at('S', 'KeyS', { ctrlKey: true, shiftKey: true }), false)).toBe(null)
    expect(coreKeyOf(at('s', 'KeyS', { ctrlKey: true, altKey: true }), false)).toBe(null)
    expect(coreKeyOf(at('s', 'KeyS'), false)).toBe(null)
    expect(coreKeyOf(at('s', 'KeyS', { ctrlKey: true }), true)).toBe(null)
  })
})

describe("the editor's own keys", () => {
  it('leave the format keys to the plugin that binds them', () => {
    const taken = editorKeys.flatMap(binding => [binding.key, binding.mac, binding.win, binding.linux])
    for (const key of ['Mod-b', 'Mod-i', 'Mod-e', 'Mod-Shift-s', 'Mod-Shift-h']) expect(taken).not.toContain(key)
  })
})
