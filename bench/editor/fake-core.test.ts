import { describe, expect, it } from 'vitest'
import { FakeCore, type Manifest } from './fake-core.ts'

const manifest = (id: string, capabilities: Manifest['capabilities']): Manifest => ({ id, name: id, version: '0.1.0', entries: {}, capabilities })
const core = (folder: 'full' | 'empty' = 'full', extra = {}) =>
  new FakeCore({ folder, plugins: [], ...extra }, [
    { manifest: manifest('reader', [{ type: 'luoshu.read', paths: ['Projects/**'] }, { type: 'ui.view' }]), real: false },
    { manifest: manifest('marks', [{ type: 'ui.read', paths: ['**'] }, { type: 'ui.decoration' }]), real: true },
  ])

describe('the fake core', () => {
  it('matches a manifest path as the core matches a scope', async () => {
    const paths = async (glob: string, path: string) => {
      const c = new FakeCore({ folder: 'full', plugins: [] }, [{ manifest: manifest('p', [{ type: 'luoshu.read', paths: [glob] }]), real: false }])
      return ((await c.call('window', 'gate.reach', { plugin: 'p', path })).reply as { result: { read: boolean } }).result.read
    }
    for (const [glob, path] of [['**', 'a/b.md'], ['**/*.png', 'assets/a.png'], ['**/*.png', 'a.png'], ['Projects/**', 'Projects/a.md']] as const) {
      expect([glob, path, await paths(glob, path)]).toEqual([glob, path, true])
    }
    // A dot segment matches no scope at all, a scope naming one included, and a glob outside the grammar matches nothing
    for (const [glob, path] of [['Projects/**', 'Home.md'], ['**', '.trash/a.md'], ['**', 'a/.hidden.md'], ['.trash/**', '.trash/a.md'], ['{a,b}.md', '{a,b}.md']] as const) {
      expect([glob, path, await paths(glob, path)]).toEqual([glob, path, false])
    }
  })

  it('reads, writes against a version and refuses a stale one', async () => {
    const c = core()
    const read = await c.call('window', 'luoshu.read', { path: 'Home.md' })
    expect(read.reply.ok).toBe(true)
    const { version } = (read.reply as { result: { version: string } }).result
    const wrote = await c.call('window', 'luoshu.write', { path: 'Home.md', text: 'x', baseVersion: version })
    expect(wrote.reply.ok).toBe(true)
    expect(wrote.events).toEqual([{ topic: 'luoshu.changed', path: 'Home.md' }])
    const stale = await c.call('window', 'luoshu.write', { path: 'Home.md', text: 'y', baseVersion: version })
    expect(stale.reply).toEqual({ ok: false, refusal: { code: 'stale' } })
  })

  it('answers an empty folder with no notes and a locked note with locked', async () => {
    expect(((await core('empty').call('window', 'luoshu.list', {})).reply as { result: { paths: string[] } }).result.paths).toEqual([])
    const c = core('full', { locked: ['Home.md'] })
    expect((await c.call('window', 'luoshu.write', { path: 'Home.md', text: 'x', baseVersion: 'a' })).reply).toEqual({ ok: false, refusal: { code: 'locked' } })
  })

  it('holds a plugin to its grants and says what it does not model', async () => {
    const c = core()
    expect((await c.call('reader', 'luoshu.read', { path: 'Home.md' })).reply).toEqual({ ok: false, refusal: { code: 'not-granted' } })
    expect((await c.call('reader', 'luoshu.read', { path: 'Projects/Beta/Ideas.md' })).reply.ok).toBe(true)
    const seen: string[] = []
    c.onUnmodelled = (_who, action) => seen.push(action)
    expect((await c.call('window', 'history.log', {})).reply).toEqual({ ok: false, refusal: { code: 'unavailable', reason: 'unmodelled' } })
    expect(seen).toEqual(['history.log'])
  })

  it('answers gate.reach from the manifest, ui.read as a read', async () => {
    const reach = (await core().call('window', 'gate.reach', { plugin: 'marks', path: 'Home.md' })).reply as { result: { read: boolean, uiRead: boolean, verbs: string[] } }
    expect(reach.result).toMatchObject({ read: true, uiRead: true, verbs: ['ui.decoration'] })
  })

  it('lists for a plugin that reads, as a read grant lists', async () => {
    const reach = (await core().call('window', 'gate.reach', { plugin: 'reader', path: 'Projects/Beta/Ideas.md' })).reply
    expect(reach).toMatchObject({ ok: true, result: { read: true, list: true, uiRead: false } })
  })

  it('leaves a note moved onto its own path where it is and refuses a move onto another', async () => {
    const c = core()
    expect((await c.call('window', 'luoshu.move', { from: 'Home.md', to: 'Home.md' })).reply.ok).toBe(true)
    expect(c.notes.has('Home.md')).toBe(true)
    expect((await c.call('window', 'luoshu.move', { from: 'Home.md', to: 'Projects/Alpha/Plan.md' })).reply).toEqual({ ok: false, refusal: { code: 'stale' } })
  })

  it('moves for a plugin only a note it may also read', async () => {
    const writer = manifest('writer', [{ type: 'luoshu.write', paths: ['**'] }, { type: 'luoshu.read', paths: ['Projects/**'] }])
    const c = new FakeCore({ folder: 'full', plugins: [] }, [{ manifest: writer, real: false }])
    expect((await c.call('writer', 'luoshu.move', { from: 'Home.md', to: 'Projects/Home.md' })).reply).toEqual({ ok: false, refusal: { code: 'not-granted' } })
    expect((await c.call('writer', 'luoshu.move', { from: 'Projects/Alpha/Plan.md', to: 'Plan.md' })).reply.ok).toBe(true)
  })

  it('answers editor.image for any image path the plugin reads and not-found for any other', async () => {
    const images: Manifest = manifest('images', [{ type: 'luoshu.read', paths: ['**'] }])
    const c = new FakeCore({ folder: 'full', plugins: [] }, [{ manifest: images, real: false }])
    const image = async (path: string) => (await c.call('window', 'editor.image', { plugin: 'images', path })).reply as { ok: boolean, result: { url: string } }
    expect((await image('assets/diagram.png')).result.url).toContain('data:image/svg+xml,')
    // The core answers a URL without looking for the file, and the load then fails: a URL that draws nothing
    expect(await image('assets/missing.png')).toEqual({ ok: true, result: { url: 'data:,' } })
    for (const path of ['Home.md', '.trash/a.png']) expect(await image(path)).toEqual({ ok: false, refusal: { code: 'not-found' } })
  })

  it('lists a plugin with a theme and no view, its views naming no frame', async () => {
    const theme: Manifest = { ...manifest('theme', []), theme: { variables: {} } }
    const files: Manifest = { ...manifest('files', [{ type: 'ui.view' }]), views: { files: { title: 'Files', kind: 'view', frame: 'files' } } }
    const c = new FakeCore({ folder: 'full', plugins: [] }, [{ manifest: theme, real: false }, { manifest: files, real: false }])
    expect((await c.call('window', 'core.views', {})).reply).toMatchObject({ ok: true, result: { plugins: [
      { plugin: 'theme', views: {}, theme: { variables: {} } },
      { plugin: 'files', views: { files: { title: 'Files', kind: 'view' } }, theme: null },
    ] } })
    expect(JSON.stringify((await c.call('window', 'core.views', {})).reply)).not.toContain('frame')
  })

  it('answers the window alone the id of its one folder and its notes closed', async () => {
    const c = core()
    expect((await c.call('window', 'core.folderId', undefined)).reply).toEqual({ ok: true, result: { id: 'bench' } })
    expect((await c.call('window', 'core.notesClosed', { pick: 1 })).reply).toEqual({ ok: true, result: null })
    for (const action of ['core.folderId', 'core.notesClosed']) expect((await c.call('reader', action, { pick: 1 })).reply).toEqual({ ok: false, refusal: { code: 'not-granted' } })
  })

  it('answers the drafts kept and keeps a plugin from clearing locks', async () => {
    const c = core()
    expect((await c.call('window', 'editor.draftsKept', {})).reply).toEqual({ ok: true, result: null })
    expect((await c.call('reader', 'lock.clear', { paths: ['Home.md'] })).reply).toEqual({ ok: false, refusal: { code: 'unavailable', reason: 'unmodelled' } })
  })
})
