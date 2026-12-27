import { afterEach, describe, expect, it, vi } from 'vitest'
import { CoreLink } from '../frontend/editor/link.ts'
import { ARRANGEMENT_WRITE_MS, Settings } from '../frontend/editor/settings.ts'
import { fakeCore, settle } from './editor-fakes.ts'

afterEach(() => {
  vi.useRealTimers()
})

function made(stored: unknown = null, arrangement: unknown = null, look: unknown = null) {
  const kept = Object.entries({ settings: stored, arrangement, look }).filter(([, value]) => value !== null)
  const space = new Map<string, unknown>(kept)
  const core = fakeCore({
    'storage.get': args => ({ ok: true, result: space.get((args as { key: string }).key) ?? null }),
    'storage.set': args => {
      const { key, value } = args as { key: string, value: unknown }
      space.set(key, value)
      return { ok: true, result: null }
    },
  })
  const link = new CoreLink(core.bridge)
  link.start()
  return { settings: new Settings(link), space, core }
}

describe('the window\'s settings', () => {
  it('starts with no theme picked, no favorites and no key owners', async () => {
    const { settings } = made()
    await settings.load()
    expect(settings.value).toEqual({ theme: null, favorites: [], keyOwners: {} })
  })

  // The layout is the drawer's own, so a layout picked before is no setting any more
  it('reads settings stored with a layout picked, or the plain layout, keeping the rest and dropping the pick', async () => {
    for (const pick of [{ layout: 'layout', plain: false }, { layout: null, plain: true }, { layout: 'tiles' }]) {
      const { settings } = made({ ...pick, theme: 'dusk', favorites: ['kanban/board'], keyOwners: { 'Mod-k': 'kanban' } })
      await settings.load()
      expect(settings.value, JSON.stringify(pick)).toEqual({ theme: 'dusk', favorites: ['kanban/board'], keyOwners: { 'Mod-k': 'kanban' } })
    }
  })

  it('keeps each change under settings in the window\'s storage and reads it back', async () => {
    const { settings, space, core } = made()
    await settings.load()
    await settings.pickTheme('dusk')
    await settings.favorite('tree/files', true)
    await settings.favorite('kanban/board', true)
    await settings.favorite('tree/files', false)
    await settings.ownKey('Mod-k', 'kanban')
    expect(space.get('settings')).toEqual({ theme: 'dusk', favorites: ['kanban/board'], keyOwners: { 'Mod-k': 'kanban' } })
    await settings.ownKey('Mod-k', null)
    expect(settings.value.keyOwners).toEqual({})
    // A page loaded again reads what the last one kept. The fake bridge has one listener, so the old link is done
    const link = new CoreLink(core.bridge)
    link.start()
    const again = new Settings(link)
    await again.load()
    expect(again.value).toEqual({ theme: 'dusk', favorites: ['kanban/board'], keyOwners: {} })
  })

  it('reads settings stored with key owners under keys as keyOwners, the theme and favorites kept', async () => {
    const { settings } = made({ layout: 'layout', plain: false, theme: 'dusk', favorites: ['kanban/board'], keys: { 'Mod-k': 'kanban' } })
    await settings.load()
    expect(settings.value).toEqual({ theme: 'dusk', favorites: ['kanban/board'], keyOwners: { 'Mod-k': 'kanban' } })
  })

  it('reads a value holding both keys and keyOwners as the defaults, the old name taken only alone', async () => {
    const { settings } = made({ layout: 'layout', plain: false, theme: null, favorites: [], keys: {}, keyOwners: {} })
    await settings.load()
    expect(settings.value).toEqual({ theme: null, favorites: [], keyOwners: {} })
  })

  it('reads a stored value of the wrong shape as the defaults', async () => {
    for (const stored of [{ theme: 7 }, 'x', { theme: null, favorites: ['a b'], keyOwners: {} }, { theme: 'Bad Id', favorites: [], keyOwners: {} }, { theme: null, favorites: [], keyOwners: {}, other: 1 }]) {
      const { settings } = made(stored)
      await settings.load()
      expect(settings.value, JSON.stringify(stored)).toEqual({ theme: null, favorites: [], keyOwners: {} })
    }
  })

  // Settings of a shape a hetu doesn't know read as the defaults whole, so the pick stays out of them: a hetu from before
  // the pick then keeps its theme, favorites and key owners
  it('keeps the pick of dark or light under look, a key of its own, and never among the settings', async () => {
    const { settings, space, core } = made({ theme: 'dusk', favorites: [], keyOwners: {} })
    await settings.load()
    expect(settings.look).toBe('dark')
    await settings.pickLook('light')
    expect(settings.look).toBe('light')
    expect(space.get('look')).toBe('light')
    await settings.favorite('tree/files', true)
    expect(space.get('settings')).toEqual({ theme: 'dusk', favorites: ['tree/files'], keyOwners: {} })
    // A page loaded again reads what the last one kept
    const link = new CoreLink(core.bridge)
    link.start()
    const again = new Settings(link)
    await again.load()
    expect(again.look).toBe('light')
    expect(again.value).toEqual({ theme: 'dusk', favorites: ['tree/files'], keyOwners: {} })
  })

  it('writes nothing for a pick of the look already shown, dark with none stored', async () => {
    const { settings, space, core } = made({ theme: 'dusk', favorites: [], keyOwners: {} })
    await settings.load()
    let told = 0
    settings.onChange = () => void told++
    await settings.pickLook('dark')
    expect(space.has('look')).toBe(false)
    await settings.pickLook('light')
    await settings.pickLook('light')
    expect(told).toBe(1)
    await settings.pickLook('dark')
    expect(told).toBe(2)
    expect(space.get('look')).toBe('dark')
    expect(core.calls('storage.set')).toHaveLength(2)
  })

  it('reads a stored look that is neither dark nor light as dark, the settings kept', async () => {
    for (const look of ['sepia', 7, { look: 'light' }]) {
      const { settings } = made({ theme: 'dusk', favorites: ['tree/files'], keyOwners: {} }, null, look)
      await settings.load()
      expect(settings.look, JSON.stringify(look)).toBe('dark')
      expect(settings.value, JSON.stringify(look)).toEqual({ theme: 'dusk', favorites: ['tree/files'], keyOwners: {} })
    }
  })

  it('keeps the look when the settings read as the defaults', async () => {
    const { settings } = made({ theme: 7 }, null, 'light')
    await settings.load()
    expect(settings.look).toBe('light')
    expect(settings.value).toEqual({ theme: null, favorites: [], keyOwners: {} })
  })

  it('holds a pick of dark or light for the run when storage refuses the write', async () => {
    const { settings, space, core } = made({ theme: 'dusk', favorites: [], keyOwners: {} })
    await settings.load()
    core.answers['storage.set'] = () => ({ ok: false, refusal: { code: 'failed' } })
    let told = 0
    settings.onChange = () => void told++
    await settings.pickLook('light')
    expect(core.calls('storage.set')).toHaveLength(1)
    expect(space.has('look')).toBe(false)
    expect(settings.look).toBe('light')
    expect(told).toBe(1)
  })

  it('reads a refused read of the settings or of the look as its default and keeps the other', async () => {
    for (const refused of ['settings', 'look']) {
      const { settings, space, core } = made({ theme: 'dusk', favorites: ['tree/files'], keyOwners: {} }, null, 'light')
      core.answers['storage.get'] = args => {
        const { key } = args as { key: string }
        return key === refused ? { ok: false, refusal: { code: 'failed' } } : { ok: true, result: space.get(key) ?? null }
      }
      await settings.load()
      expect(settings.look, refused).toBe(refused === 'look' ? 'dark' : 'light')
      expect(settings.value, refused).toEqual(refused === 'settings' ? { theme: null, favorites: [], keyOwners: {} } : { theme: 'dusk', favorites: ['tree/files'], keyOwners: {} })
    }
  })

  it('tells its listener after each change', async () => {
    const { settings } = made()
    let told = 0
    settings.onChange = () => void told++
    await settings.load()
    await settings.favorite('tree/files', true)
    await settle()
    expect(told).toBe(2)
  })

  it("reads the layout's arrangement kept under arrangement apart from the settings, null with none kept", async () => {
    const kept = { places: { 'p/board': { column: 'left', order: 0, byHand: true } } }
    const { settings } = made(null, kept)
    await settings.load()
    expect(settings.arrangement).toEqual(kept)
    const none = made()
    await none.settings.load()
    expect(none.settings.arrangement).toBeNull()
  })

  it("keeps the layout's arrangement under arrangement without telling the settings' listener", async () => {
    const { settings, space } = made()
    let told = 0
    await settings.load()
    settings.onChange = () => void told++
    settings.keepArrangement({ widths: { left: 300, right: 240 } })
    expect(settings.arrangement).toEqual({ widths: { left: 300, right: 240 } })
    await settings.writeArrangement()
    expect(space.get('arrangement')).toEqual({ widths: { left: 300, right: 240 } })
    expect(space.has('settings')).toBe(false)
    expect(settings.arrangement).toEqual({ widths: { left: 300, right: 240 } })
    expect(told).toBe(0)
  })

  // A plugin opening and closing a view in a loop moves the layout each time, which writes nothing each time
  it(`writes a burst of arrangements once, the latest, ${ARRANGEMENT_WRITE_MS} ms after the first, and none with nothing new`, async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { settings, space, core } = made()
    const load = settings.load()
    await vi.advanceTimersByTimeAsync(0)
    await load
    const writes = () => core.calls('storage.set').length
    for (let at = 0; at < 50; at++) settings.keepArrangement({ at })
    await vi.advanceTimersByTimeAsync(ARRANGEMENT_WRITE_MS - 1)
    expect(writes()).toBe(0)
    await vi.advanceTimersByTimeAsync(1)
    expect(writes()).toBe(1)
    expect(space.get('arrangement')).toEqual({ at: 49 })
    await vi.advanceTimersByTimeAsync(ARRANGEMENT_WRITE_MS * 3)
    await settings.writeArrangement()
    expect(writes()).toBe(1)
    settings.keepArrangement({ at: 50 })
    await settings.writeArrangement()
    expect(writes()).toBe(2)
    await vi.advanceTimersByTimeAsync(ARRANGEMENT_WRITE_MS * 3)
    expect(writes()).toBe(2)
  })
})
