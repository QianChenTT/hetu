import type { CoreViewsPlugin } from '../../api/actions.ts'
import { DEFAULT_LINK_COLOR, type Payload, tokenNames } from '../../api/ui.ts'
import { Drawer, type PortLike } from './bridge.ts'
import { accepts, type Rect, DragGesture, fraction, splitSizes, zoneAt } from './drag.ts'
import { type DrawHooks, fillerOf, taggedOf } from './draw.ts'
import { EditorViews } from './editor.ts'
import { viewsHost } from '../../api/ids.ts'
import { CORE_KEY_NAMES, type CoreKey, coreKeyOf, keyName } from '../../api/keys.ts'
import { Layers } from './layers.ts'
import { type Bridge, CoreLink } from './link.ts'
import { drawMenu, type MenuData } from './menu.ts'
import { type NoteRefused, Notes } from './notes.ts'
import { noteBar, openFailedText, type NoteAction } from './note-bar.ts'
import { Frames } from './frames.ts'
import { onOwnMessage } from '../lib/own-messages.ts'
import { RawSource, rawBox } from './raw.ts'
import { Settings } from './settings.ts'
import { type BannerLine, Shell } from './shell.ts'
import { EditorStore, type EditorState, type Layer, noticeOf, titleText } from './store.ts'
import { themeStyle } from './theme.ts'
import { SKELETON } from './ui-port.ts'

// The editor window's page, the drawer: the banner, the notes in CodeMirror, the raw view, the
// views menu, the layout's skeleton with the views in it and each plugin's port. Everything here is drawn as text,
// never markup a plugin or a note wrote, and what plugins draw stays below the core layer

// The preload's bridge, there only in the window's top frame
const bridge = (window as unknown as { hetu?: Bridge }).hetu
const mac = /Mac/.test(navigator.userAgent)
// The nonce main put on this script and named in the page's policy, read while the script runs
const styleNonce = (document.currentScript as HTMLScriptElement | null)?.nonce ?? ''

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (found === null) throw new Error(`the page has no #${id}`)
  return found as T
}

function button(text: string, act: () => void): HTMLButtonElement {
  const made = document.createElement('button')
  made.type = 'button'
  made.textContent = text
  made.addEventListener('click', act)
  return made
}

// A line's hide control. A press of the mouse leaves focus where it is
function hideButton(shell: Shell, { name, count }: NonNullable<BannerLine['hide']>): HTMLButtonElement {
  const made = document.createElement('button')
  made.type = 'button'
  made.textContent = 'Hide'
  made.ariaLabel = name
  made.addEventListener('click', event => {
    if (event.isTrusted) shell.hideUnsigned(count)
  })
  made.addEventListener('mousedown', event => {
    if (document.activeElement !== document.body) event.preventDefault()
  })
  return made
}

// Each line and notice as text. A notice is a button that opens the trusted window at its request. Focus in the banner
// stays on its hide control, else goes to the banner or, with no line left, to the title under it. Neither takes a press,
// so a held Enter presses nothing more
function drawBanner(shell: Shell, { lines, notices }: EditorState['banner']): void {
  const banner = element('banner')
  const focused = document.activeElement
  const held = banner.contains(focused)
  banner.replaceChildren(...lines.map(line => {
    const item = document.createElement('li')
    item.textContent = line.text
    if (line.hide !== null) item.append(hideButton(shell, line.hide))
    return item
  }))
  banner.hidden = lines.length === 0
  if (banner.hidden && held) element('title').focus()
  else if (held && focused !== banner) (banner.querySelector('button') ?? banner).focus()
  const shown = element('notices')
  shown.replaceChildren(...notices.map(notice => button(notice.text, () => shell.open(notice.id))))
  shown.hidden = notices.length === 0
}

// A press followed on the window until it is released, as a click or a drag
function track(start: PointerEvent, moved: (event: PointerEvent, dragging: boolean) => void, ended: (event: PointerEvent, how: 'drop' | 'click' | 'cancel') => void): void {
  const gesture = new DragGesture(start.clientX, start.clientY)
  const move = (event: PointerEvent) => {
    if (event.isTrusted) moved(event, gesture.move(event.clientX, event.clientY) === 'dragging')
  }
  const up = (event: PointerEvent) => {
    window.removeEventListener('pointermove', move, true)
    window.removeEventListener('pointerup', up, true)
    window.removeEventListener('pointercancel', up, true)
    ended(event, event.type === 'pointercancel' || !event.isTrusted ? 'cancel' : gesture.end())
  }
  window.addEventListener('pointermove', move, true)
  window.addEventListener('pointerup', up, true)
  window.addEventListener('pointercancel', up, true)
}

function start(bridge: Bridge): void {
  const link = new CoreLink(bridge)
  link.start()
  // An open note's name as its tab and the bar say it
  const noteName = (id: string) => {
    const note = notes?.opened.get(id)
    return note === undefined ? null : `${note.path}${note.dirty ? ' (unsaved)' : ''}`
  }
  const store = new EditorStore(noteName)
  const shell = new Shell(link, (lines, notices) => store.setBanner(lines, notices))
  const settings = new Settings(link)
  let declared: CoreViewsPlugin[] = []
  let themeFallback = false

  let notes: Notes | null = null
  let drawer: Drawer | null = null
  let layers: Layers | null = null
  let frames: Frames | null = null
  const views = new EditorViews(element('editors'), store, {
    created: instance => drawer?.opened(instance),
    viewport: (instance, from, to) => drawer?.viewport(instance, from, to),
    changed: (instance, changes, remote, hid) => {
      drawer?.changed(instance, changes)
      if (!remote) {
        notes?.changed(instance.id)
        store.noteChanged(instance.id)
      }
      for (const plugin of hid) notes?.edited(instance.id, plugin)
      layers?.schedule()
      drawRawSoon()
    },
    key: (instance, event) => {
      const name = keyName(event, mac)
      return name !== null && drawer !== null && drawer.key(instance, name)
    },
    focused: () => layers?.schedule(),
    link: (instance, hit) => drawer?.linkClicked(instance, hit),
    // Each plugin's reach to the note is judged again at its new path. A gone or locked notice no longer holds
    moved: instance => {
      drawer?.forget()
      const notice = store.snapshot().notices.get(instance.id)?.kind
      if (notice === 'gone' || notice === 'locked') store.dropNotice(instance.id)
      store.noteChanged(instance.id)
    },
  }, styleNonce, mac)
  const theNotes = new Notes(link, views, notice => store.setNotice(notice))
  notes = theNotes
  const theDrawer = new Drawer(link, () => views.instances(), (instance, plugin) => theNotes.edited(instance, plugin), {
    mac,
    ui: {
      settings: () => settings.value,
      hooks: {
        drawn: (owner, surface) => layers?.drawn(owner, surface),
        changed: () => {
          layers?.changed()
          drawMenuSoon()
        },
        arranged: arrangement => settings.keepArrangement(arrangement),
        // The human's own click, so the note takes focus
        showNote: instance => views.show(instance),
        // A post that lands answers null, so a missing Frames has to be told apart from it
        post: (owner, instance, data) => (frames === null ? 'unavailable' : frames.post(owner, instance, data)),
        // A plugin's open adds the note without taking the human's focus or the current note from them
        open: (path, reads) => openNote(path, null, reads),
      },
    },
  })
  drawer = theDrawer
  const ui = theDrawer.ui
  const raw = new RawSource(link, theNotes, id => views.text(id))

  // ---- the layers plugins draw in

  const stage = element('stage')
  const ghost = element('drag-ghost')
  const mark = element('drop-mark')
  const zoneOutlines = element('drop-zones')
  const drawHooks = (owner: string, surface: string): DrawHooks => ({
    event: (node, type, value) => ui.nodeEvent(owner, surface, node, type, value),
    dragStart: (_node, payload, event) => payloadDrag(owner, payload, event),
    // The human's own gesture, as a click on it is
    payloadActivated: (_node, payload) => {
      if (payload.type === 'note') void openNote(payload.value, owner)
    },
    divider: (node, index, event, split) => dividerDrag(owner, surface, node, index, event, split),
    iconUrl: src => `hetu://${viewsHost(owner)}/icon/${src}`,
    imageUrl: async path => {
      const got = await link.call('editor.image', { plugin: owner, path })
      return got.ok ? (got.result as { url: string }).url : null
    },
    scrolled: () => listScrolled(owner, surface),
  })
  const theFrames = new Frames(link, element('editors'), (owner, instance, data) => ui.frameMessage(owner, instance, data), instance => {
    const held = ui.views.get(instance)
    return held === null || held.down
  })
  frames = theFrames
  const theLayers = new Layers(
    { stage, base: element('base'), lifted: element('editors'), overlay: element('overlay'), empty: element('empty') },
    {
      ui,
      editors: views,
      frames: theFrames,
      titles: {
        view: id => {
          const held = ui.views.get(id)
          // The plugin by its id, which the core checks and no plugin can make read as hetu
          return held === null ? null : { text: `${held.owner} · ${held.runtimeTitle ?? held.spec.title}`, down: held.down }
        },
        note: noteName,
      },
      hooks: {
        drawHooks,
        titlePressed: (instance, event) => viewDrag(instance, event),
        titleClicked: (owner, node) => ui.nodeEvent(owner, SKELETON, node, 'click'),
        state: geometry => {
          if (store.snapshot().layer === 'raw') layRaw()
          ui.state({ ...geometry, views: ui.views.list(settings.value.favorites), editors: views.ids(), current: views.current() })
        },
        // Only when a view came or went, since drawing the menu again closes a select open in it
        viewsShownChanged: () => drawMenuSoon(),
      },
    },
  )
  layers = theLayers
  views.onShow = () => theLayers.place()

  // Where the pointer is on the stage
  const onStage = (event: PointerEvent) => {
    const box = stage.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  function showAt(target: HTMLElement, box: { left: number, top: number, width: number, height: number } | null): void {
    target.hidden = box === null
    if (box === null) return
    const at = stage.getBoundingClientRect()
    target.style.left = `${at.left + box.left}px`
    target.style.top = `${at.top + box.top}px`
    target.style.width = `${box.width}px`
    target.style.height = `${box.height}px`
  }

  function moveGhost(event: PointerEvent, text: string): void {
    ghost.textContent = text
    ghost.hidden = false
    ghost.style.left = `${event.clientX + 12}px`
    ghost.style.top = `${event.clientY + 12}px`
  }

  // A view's title dragged onto one of the layout's zones. The zones light up as the pointer moves with no worker asked,
  // and only the drop goes to the layout
  function viewDrag(instance: string, start: PointerEvent): void {
    const held = ui.views.get(instance)
    if (held === null || ui.drawing() === null) return
    const text = `${ui.views.name(held.owner)} · ${held.spec.title}`
    let zones = theLayers.zones()
    let outlined = ''
    track(start, (event, dragging) => {
      if (!dragging) return
      moveGhost(event, text)
      const at = onStage(event)
      // Read again on each move, so a layout drawn again mid-drag is outlined and hit where it is now
      zones = theLayers.zones()
      const drawn = JSON.stringify(zones.map(zone => [zone.zone, zone.rect]))
      if (drawn !== outlined) {
        outlined = drawn
        outlineZones(zones)
      }
      showAt(mark, zoneAt(zones, at.x, at.y)?.rect ?? null)
    }, (event, how) => {
      ghost.hidden = true
      mark.hidden = true
      zoneOutlines.hidden = true
      zoneOutlines.replaceChildren()
      if (how !== 'drop') return
      const at = onStage(event)
      const zone = zoneAt(zones, at.x, at.y)
      if (zone === null) return
      const where = fraction(zone.rect, at.x, at.y)
      ui.viewDropped(instance, zone.zone, where.x, where.y)
    })
  }

  // Every zone outlined and named, so the human sees where a view can go. A name sits outside a zone too thin to hold it:
  // above a short one, to the left of one at the stage's right edge
  function outlineZones(zones: readonly { zone: string, rect: Rect }[]): void {
    const width = stage.clientWidth
    zoneOutlines.replaceChildren(...zones.map(zone => {
      const box = document.createElement('div')
      box.className = 'drop-zone'
      if (zone.rect.height < 24) box.classList.add('short')
      if (zone.rect.left + 96 > width) box.classList.add('at-right')
      const name = document.createElement('span')
      name.textContent = zone.zone
      box.append(name)
      showAt(box, zone.rect)
      return box
    }))
    zoneOutlines.hidden = zones.length === 0
  }

  // What a payload would land on under the pointer: an editor for a note's path, or a node that accepts it
  function dropTarget(event: PointerEvent, payload: Payload): { editor: true } | { owner: string, surface: string, node: string, element: HTMLElement } | null {
    const under = document.elementFromPoint(event.clientX, event.clientY)
    if (under === null) return null
    if (payload.type === 'note' && (under.closest('.editor') !== null || under.closest('#empty') !== null)) return { editor: true }
    const tag = taggedOf(under)
    if (tag === null || !accepts(tag.tree.accepts(tag.id), payload)) return null
    return { owner: tag.tree.owner, surface: tag.tree.surface, node: tag.id, element: tag.tree.element(tag.id) as HTMLElement }
  }

  // A node's payload dragged onto a node that accepts its type, or a note's path onto an editor, which opens it. A
  // click on a node carrying a note's path opens the note too. The gesture is the human's, so the window's own read
  // opens it and the target still needs its own grant to read the note
  function payloadDrag(owner: string, payload: Payload, start: PointerEvent): void {
    track(start, (event, dragging) => {
      if (!dragging) return
      moveGhost(event, payload.value)
      const target = dropTarget(event, payload)
      if (target === null) showAt(mark, null)
      else if ('editor' in target) showAt(mark, { left: 0, top: 0, width: stage.clientWidth, height: stage.clientHeight })
      else {
        const box = target.element.getBoundingClientRect()
        const at = stage.getBoundingClientRect()
        showAt(mark, { left: box.left - at.left, top: box.top - at.top, width: box.width, height: box.height })
      }
    }, (event, how) => {
      ghost.hidden = true
      mark.hidden = true
      if (how === 'click') {
        if (payload.type === 'note') void openNote(payload.value, owner)
        return
      }
      if (how !== 'drop') return
      const target = dropTarget(event, payload)
      if (target === null) return
      if ('editor' in target) void openNote(payload.value, owner)
      else ui.nodeEvent(target.owner, target.surface, target.node, 'drop', undefined, payload)
    })
  }

  // A split's divider moved by the drawer while the pointer moves. The owner hears the sizes once it is released
  function dividerDrag(owner: string, surface: string, node: string, index: number, start: PointerEvent, split: HTMLElement): void {
    const spec = theLayers.treeOf(owner, surface).node(node)
    if (spec?.kind !== 'split') return
    const children = [...split.children].filter(child => !(child as HTMLElement).dataset.divider) as HTMLElement[]
    const across = spec.direction === 'row'
    const from = children.map(child => (across ? child.getBoundingClientRect().width : child.getBoundingClientRect().height))
    let sizes = from.map(size => Math.round(size))
    track(start, event => {
      const delta = across ? event.clientX - start.clientX : event.clientY - start.clientY
      sizes = splitSizes(from, spec.min, index, Math.round(delta)).map(size => Math.round(size))
      const filler = fillerOf(spec.sizes, children.length)
      children.forEach((child, at) => child.style.setProperty('flex', at === filler ? '1 1 0' : `0 0 ${sizes[at]}px`))
      theLayers.schedule()
    }, (_event, how) => {
      if (how !== 'cancel') ui.resized(owner, surface, node, sizes)
    })
  }

  const listsQueued = new Set<string>()
  function listScrolled(owner: string, surface: string): void {
    const key = `${owner} ${surface}`
    if (listsQueued.has(key)) return
    listsQueued.add(key)
    requestAnimationFrame(() => {
      listsQueued.delete(key)
      theLayers.treeOf(owner, surface).refresh()
      theLayers.schedule()
    })
  }

  // ---- views, themes and settings

  async function readViews(): Promise<void> {
    const got = await link.call('core.views')
    if (!got.ok) return
    declared = (got.result as { plugins: CoreViewsPlugin[] }).plugins
    ui.views.declared(declared)
    applyTheme()
    theLayers.changed()
    drawMenuSoon()
  }

  // The picked theme's variables on the base and lifted layers only, never the core layer
  let themed: string[] = []
  function applyTheme(): void {
    const spec = declared.find(plugin => plugin.plugin === settings.value.theme)?.theme ?? null
    const { variables, editorFallback } = themeStyle(spec)
    themeFallback = editorFallback
    for (const target of [element('base'), element('editors')]) {
      for (const name of themed) target.style.removeProperty(name)
      for (const [name, value] of Object.entries(variables)) target.style.setProperty(name, value)
    }
    themed = Object.keys(variables)
    // What the page draws with, each token as the theme or shell.css set it and links in hetu's color unless the theme
    // gives one, offered to the frames and to main, which serves it at the root of each frame's ticket
    const drawn = getComputedStyle(element('editors'))
    const offer: Record<string, string> = { '--hetu-color-editor-link': DEFAULT_LINK_COLOR }
    for (const name of [...tokenNames, 'color-editor-link']) {
      const value = drawn.getPropertyValue(`--hetu-${name}`).trim()
      if (value !== '') offer[`--hetu-${name}`] = value
    }
    theFrames.theme(offer)
  }

  settings.onChange = () => {
    applyTheme()
    theLayers.favorites = settings.value.favorites
    theLayers.changed()
    drawMenuSoon()
  }

  // ---- the views menu, in the core layer

  let menuQueued = false
  function menuData(): MenuData {
    const name = (id: string) => declared.find(plugin => plugin.plugin === id)?.name ?? id
    const shown = theLayers.shownViews()
    return {
      themes: declared.filter(plugin => plugin.theme !== null).map(plugin => ({ id: plugin.plugin, name: plugin.name })),
      theme: settings.value.theme,
      themeFallback,
      views: declared.flatMap(plugin => Object.entries(plugin.views).map(([view, spec]) => {
        const key = `${plugin.plugin}/${view}`
        const first = ui.views.all().find(held => held.owner === plugin.plugin && held.view === view && held.first) ?? null
        return {
          key, name: `${plugin.name} (${plugin.plugin})`, title: spec.title, item: spec.kind === 'item',
          running: first !== null && !first.down, favorite: settings.value.favorites.includes(key),
          // Hide and Show ask the layout, so with none drawing there is no button
          instance: ui.drawing() === null ? null : first?.instance ?? null, shown: first !== null && shown.has(first.instance),
        }
      })),
      conflicts: theDrawer.conflicts().map(conflict => ({
        key: conflict.key, plugins: conflict.plugins.map(id => ({ id, name: `${name(id)} (${id})` })), owner: settings.value.keyOwners[conflict.key] ?? null,
      })),
    }
  }

  function drawMenuSoon(): void {
    if (store.snapshot().layer !== 'menu' || menuQueued) return
    menuQueued = true
    requestAnimationFrame(() => {
      menuQueued = false
      if (store.snapshot().layer === 'menu') drawTheMenu()
    })
  }

  function drawTheMenu(): void {
    drawMenu(element('menu-body'), menuData(), {
      pickTheme: id => void settings.pickTheme(id),
      favorite: (key, on) => void settings.favorite(key, on),
      show: instance => ui.openView(instance),
      hide: instance => ui.closeView(instance),
      ownKey: (key, plugin) => void settings.ownKey(key, plugin),
    })
  }

  // The page's own layers, the one open and no other. With none open focus is the note's
  function drawLayers(layer: Layer | null): void {
    element('menu').hidden = layer !== 'menu'
    element('raw').hidden = layer !== 'raw'
    if (layer === 'menu') drawTheMenu()
    else if (layer === 'raw') openRaw()
    if (layer === null) views.focus()
    else element(layer).focus()
  }

  element('views').addEventListener('click', () => store.toggle('menu'))
  element('menu-close').addEventListener('click', () => store.setLayer(null))

  // ---- the note on screen

  function drawNoteBar(notice: ReturnType<typeof noticeOf>): void {
    const bar = element('note-bar')
    bar.hidden = notice === null
    if (notice === null) {
      element('note-text').textContent = ''
      element('note-actions').replaceChildren()
      return
    }
    const id = notice.instance
    const clear = () => store.dropNotice(id)
    const reload = () => {
      clear()
      void theNotes.reload(id).then(() => store.noteChanged(id))
    }
    const actions: Record<NoteAction, [string, () => void]> = {
      restore: ['Restore', () => {
        theNotes.restore(id)
        clear()
      }],
      discard: ['Discard', () => void theNotes.discard(id).then(clear)],
      reload: ['Reload', reload],
      'keep-mine': ['Keep mine', clear],
      dismiss: ['Dismiss', clear],
      'take-over': ['Take over', () => void theNotes.takeOver(id).then(saved => {
        if (saved !== null) settled(id, saved)
      })],
    }
    const shown = noteBar(notice)
    element('note-text').textContent = shown.text
    element('note-actions').replaceChildren(...shown.actions.map(action => button(...actions[action])))
  }

  // via names the plugin whose node the human opened the note from, and the note takes focus. With via null, a plugin's
  // open, which isn't the human's: the note goes beside the others for the layout to place, the current one staying
  // current, and reads judges the path the luoshu resolved. stay shows the human's note in front and leaves focus where it
  // is, in the frame the human pressed in
  async function openNote(path: string, via: string | null, reads?: (resolved: string) => Promise<boolean>, stay = false): Promise<void> {
    const focus = via !== null
    try {
      const id = await theNotes.open(path, reads)
      const opened = views.instance(id)
      if (via !== null && opened !== undefined) void drawer?.humanOpened(opened, via)
      if (!focus) {
        // With no note current nothing the human types can go astray, so it becomes current, still without focus
        if (views.current() === null) views.show(id, false)
        else theLayers.schedule()
        return
      }
      views.show(id, !stay)
    } catch (err) {
      if (!focus) return
      const { code, reason } = err as Partial<NoteRefused>
      store.setFailed(openFailedText(path, code ?? 'failed', reason))
    }
  }

  // Every dirty note kept as a draft before hetu quits, so nothing typed in the last second is lost
  async function quit(): Promise<void> {
    await theNotes.keepAll()
    await link.call('app.quit')
  }

  async function save(): Promise<void> {
    const id = views.current()
    if (id !== null) settled(id, await theNotes.save(id))
  }

  // A save that landed clears the note's notice, a draft's offer aside
  function settled(id: string, saved: Awaited<ReturnType<Notes['save']>>): void {
    if (saved === 'saved' && store.snapshot().notices.get(id)?.kind !== 'draft') store.dropNotice(id)
    store.noteChanged(id)
    theLayers.schedule()
  }

  // ---- the raw view

  let rawPick: string | undefined
  let rawQueued = false
  let rawAsked = 0

  async function drawRaw(): Promise<void> {
    const asked = ++rawAsked
    const shown = await raw.show(views.current(), rawPick)
    // A read that ends after a later one was asked is of a note the view no longer shows
    if (asked !== rawAsked) return
    element('raw-title').textContent = shown === null ? 'Nothing written yet' : shown.path
    element('raw-text').textContent = shown === null ? '' : shown.text
    const recent = raw.recent()
    element('raw-recent').replaceChildren(...['', ...recent].map(path => {
      const option = document.createElement('option')
      option.value = path
      option.textContent = path === '' ? '(the note in the editor)' : path
      option.selected = path === (rawPick ?? '')
      return option
    }))
  }

  // Over the editor on screen, laid again each time the layers are placed
  function layRaw(): void {
    const at = element('stage').getBoundingClientRect()
    const current = views.current()
    const box = rawBox(current === null ? null : views.windowBox(current), { left: at.left, top: at.top, width: at.width, height: at.height })
    const style = element('raw').style
    style.left = `${box.left}px`
    style.top = `${box.top}px`
    style.width = `${box.width}px`
    style.height = `${box.height}px`
  }

  // While the raw view is open, at most once a frame as the human types
  function drawRawSoon(): void {
    if (store.snapshot().layer !== 'raw' || rawQueued) return
    rawQueued = true
    requestAnimationFrame(() => {
      rawQueued = false
      if (store.snapshot().layer === 'raw') void drawRaw()
    })
  }

  // The current note's text, until another is picked
  function openRaw(): void {
    rawPick = undefined
    layRaw()
    void drawRaw()
  }

  element('raw-recent').addEventListener('change', () => {
    const value = element<HTMLSelectElement>('raw-recent').value
    rawPick = value === '' ? undefined : value
    void drawRaw()
  })
  element('raw-close').addEventListener('click', () => store.setLayer(null))
  for (const topic of ['luoshu.changed', 'luoshu.outside']) link.on(topic, drawRawSoon)

  // ---- the core keys, taken before CodeMirror, any view or any binding

  function coreKey(core: CoreKey): void {
    if (core === 'raw') store.toggle('raw')
    else if (core === 'save') void save()
    else void quit()
  }

  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && store.snapshot().layer !== null) {
      event.preventDefault()
      store.setLayer(null)
      return
    }
    const core = coreKeyOf(event, mac)
    if (core === null) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    coreKey(core)
  }, true)

  // A key outside the editors and the core layer: the focused view's own bindings, then the global ones. In an editor
  // CodeMirror's own keymaps come first and hand the rest to the bindings themselves
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || !event.isTrusted) return
    const active = document.activeElement
    if (active === null || active.closest('.cm-editor, #raw, #menu') !== null) return
    const name = keyName(event, mac)
    if (name === null) return
    // On the bar's own buttons only the global bindings, a plugin's quick open among them
    if (active.closest('#bar, #note-bar, #notices') !== null) {
      if (theDrawer.key(null, name)) event.preventDefault()
      return
    }
    const tag = taggedOf(active)
    const took = tag !== null && tag.tree.surface !== SKELETON ? theDrawer.viewKey(tag.tree.surface, name) : theDrawer.key(null, name)
    if (took) event.preventDefault()
  })
  // A key pressed in a frame never reaches the page, so main matches the views' bindings itself
  ui.onBindings = (owner, keys) => void link.call('editor.viewKeys', { plugin: owner, keys })

  element('raw-open').addEventListener('click', () => store.toggle('raw'))
  element('security').addEventListener('click', () => shell.open())

  // ---- each plugin's port to the bridge, from main through the preload

  onOwnMessage<{ hetu?: unknown, plugin?: unknown, incarnation?: unknown, key?: unknown, url?: unknown, press?: { down?: unknown, x?: unknown, y?: unknown } }>((data, event) => {
    // A core key main took before any frame could, since a frame with focus would hear it first
    if (data?.hetu === 'key' && typeof data.key === 'string' && (CORE_KEY_NAMES as readonly string[]).includes(data.key)) {
      coreKey(data.key as CoreKey)
      return
    }
    // Main moving focus into a frame, which counts as the core's own move
    if (data?.hetu === 'focus-frame') {
      const instance = typeof data.url === 'string' ? theFrames.instanceAt(data.url) : null
      if (instance !== null) theFrames.focusFrame(instance)
      return
    }
    // A key a plugin's views bound, pressed while focus was in that frame of the plugin's
    if (data?.hetu === 'view-key') {
      const instance = typeof data.url === 'string' ? theFrames.instanceAt(data.url) : null
      if (instance !== null && typeof data.key === 'string') ui.viewKey(instance, data.key)
      return
    }
    // A key main dropped on its way to a frame focus wasn't let into, so focus leaves that frame now
    if (data?.hetu === 'key-dropped') {
      theFrames.keyDropped()
      return
    }
    // A press main saw, a frame's own included, which the page alone never hears
    if (data?.hetu === 'press') {
      theFrames.pushed(data.press)
      return
    }
    if (typeof data?.plugin !== 'string' || typeof data.incarnation !== 'number') return
    const port = event.ports[0]
    if (data.hetu === 'drawer' && port !== undefined) theDrawer.connect(data.plugin, data.incarnation, port as unknown as PortLike)
    else if (data.hetu === 'drawer-end') theDrawer.end(data.plugin, data.incarnation)
  })

  link.on('core.status', () => void readViews())
  link.on('core.security', () => void readViews())

  // A frame that took focus on its own gives it back to the note and the core records it. The page sees focus leave its
  // own document for a frame as a blur
  theFrames.onTheft = (url, again) => {
    views.focus()
    if (!again) void link.call('editor.focusTaken', { url })
  }
  // Main told the frame focus is let into, through the preload, so it drops keys headed for any other frame
  theFrames.onLetIn = url => window.postMessage({ hetu: 'focus-let-in', url }, location.origin)
  theFrames.onOpen = (owner, path, human, dropped) => void (human ? openNote(path, owner, dropped ? ui.resolvedReads(owner) : undefined, !dropped) : theDrawer.frameOpen(owner, path).catch(() => { /* refused: nothing opens, as for editor.open */ }))
  window.addEventListener('blur', () => theFrames.focusMoved())
  document.addEventListener('focusin', () => theFrames.focusMoved())

  // ---- the page's own DOM, drawn again as what it shows in the store changes

  store.watch(titleText, text => {
    element('title').textContent = text
    // The note's tab says the same name
    theLayers.schedule()
  })
  store.watch(noticeOf, drawNoteBar)
  store.watch(state => state.banner, banner => drawBanner(shell, banner))
  store.watch(state => state.layer, drawLayers)
  store.watch(state => state.current, drawRawSoon)

  shell.start()
  theNotes.start()
  theDrawer.start()
  raw.start()
  // A change made in the last moments is written as the page goes
  window.addEventListener('pagehide', () => void settings.writeArrangement())
  void settings.load().then(() => {
    ui.arrangementLoaded(settings.arrangement)
    return readViews()
  })
  theLayers.place()
}

if (bridge !== undefined) start(bridge)
