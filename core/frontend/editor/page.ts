import { createElement, createRef } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import type { CoreViewsPlugin } from '../../api/actions.ts'
import { type Payload, tokenNames } from '../../api/ui.ts'
import { keepHeldKey, keyActs, placeSince, textActs } from './acts.ts'
import { Drawer, type PortLike } from './bridge.ts'
import { accepts, type Rect, DragGesture, fraction, zoneAt } from './drag.ts'
import { dividerHold, type DrawHooks, splitChildren, taggedOf } from './draw.ts'
import { CoreLayer } from './core-layer.tsx'
import { EditorViews } from './editor.ts'
import { viewHooks } from './view-hooks.ts'
import { viewsHost } from '../../api/ids.ts'
import { CORE_KEY_NAMES, type CoreKey, coreKeyOf, keyName } from '../../api/keys.ts'
import { bindingKey } from './keys.ts'
import { Layers } from './layers.ts'
import { CoreLink } from './link.ts'
import type { MenuActs, MenuData } from './menu.tsx'
import type { NoteNotice, NoteRefused } from './note-types.ts'
import { Notes } from './notes.ts'
import { openFailedText, type NoteAction } from './note-bar.ts'
import { FOCUS_WATCH_MS, Frames } from './frames.ts'
import { watchOver } from './press-boxes.ts'
import { onOwnMessage } from '../lib/own-messages.ts'
import { ownEditsOnly } from './own-edits.ts'
import { systemDrawsButtons, WindowState } from '../lib/window-bar.tsx'
import type { PressBridge } from '../preload/press-bridge.ts'
import type { WindowBridge } from '../preload/window-bridge.ts'
import { OpenLayers } from '../ui/open-layers.ts'
import { RawSource, rawBox } from './raw.ts'
import { Settings } from './settings.ts'
import { Shell } from './shell.ts'
import { ShortcutViews } from './shortcut-focus.ts'
import { type EditorState, EditorStore, type Layer } from './store.ts'
import { themeStyle } from './theme.ts'
import { type Clicked, LAYOUT_OWNER, SKELETON } from './ui-port.ts'

// The editor window's page, the drawer: the banner, the notes in CodeMirror, the raw view, the
// views menu, the layout's skeleton with the views in it and each plugin's port. Everything here is drawn as text,
// never markup a plugin or a note wrote, and what plugins draw stays below the core layer

// The preload's bridge, there only in the window's top frame
const bridge = (window as unknown as { hetu?: WindowBridge }).hetu
const presses = (window as unknown as { hetuPresses?: PressBridge }).hetuPresses
const mac = /Mac/.test(navigator.userAgent)
// The system's own window buttons sit over the bar's left end, which keeps room for them
if (systemDrawsButtons()) document.documentElement.classList.add('system-buttons')
// The nonce main put on this script and named in the page's policy, read while the script runs
const styleNonce = (document.currentScript as HTMLScriptElement | null)?.nonce ?? ''

function element<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (found === null) throw new Error(`the page has no #${id}`)
  return found as T
}

const pass = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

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

function start(bridge: WindowBridge): void {
  const link = new CoreLink(bridge)
  link.start()
  // An open note's name, which its tab and the bar's title read from the store. The window's title and the edited dot read
  // the note itself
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
  const views = new EditorViews(element('editors'), store, viewHooks(store, () => ({ notes, drawer, layers }), drawRawSoon, endNotice, mac), styleNonce, mac)
  const theNotes = new Notes(link, views, (notice, over) => store.setNotice(notice, over))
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
        showNote,
        focusOpened: (instance, node) => shortcutViews.opened(instance, node),
        // A post that lands answers null, so a missing Frames has to be told apart from it
        post: (owner, instance, data) => (frames === null ? 'unavailable' : frames.post(owner, instance, data)),
        // A plugin's open adds the note without taking the human's focus or the current note from them, unless it follows
        // their click on its link mark
        open: (path, reads, clicked) => openNote(path, null, reads, () => clicked?.place ?? 'behind'),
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
    // As the human's own, as Enter on that row is (D-930)
    rowEntered: (note, since) => void openSince(note, owner, since),
    acts: () => acts,
    divider: (node, index, event, split) => dividerDrag(owner, surface, node, index, event, split),
    dividerMoved: (node, sizes) => ui.resized(owner, surface, node, sizes),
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
  // What is open over the notes, the window's one, whatever draws it
  const openLayers = new OpenLayers(focusNote)
  const theLayers = new Layers(
    { stage, base: element('base'), lifted: element('editors'), empty: element('empty') },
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
        note: id => store.snapshot().names.get(id) ?? null,
      },
      hooks: {
        drawHooks,
        titlePressed: (instance, event) => viewDrag(instance, event),
        titleClicked: (owner, node) => ui.nodeEvent(owner, SKELETON, node, 'click'),
        state: geometry => {
          if (store.snapshot().layer === 'raw') layRaw()
          ui.state({ ...geometry, views: ui.views.list(settings.value.favorites), editors: views.ids(), current: views.current() })
          shortcutViews.placed()
        },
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
      if ('editor' in target) void openSince(payload.value, owner, acts)
      else ui.nodeEvent(target.owner, target.surface, target.node, 'drop', undefined, payload)
    })
  }

  // A split's divider moved by the drawer while the pointer moves. The owner hears the sizes once it is released
  function dividerDrag(owner: string, surface: string, node: string, index: number, start: PointerEvent, split: HTMLElement): void {
    const spec = theLayers.treeOf(owner, surface).node(node)
    if (spec?.kind !== 'split') return
    const children = splitChildren(split)
    const own = owner === LAYOUT_OWNER
    const held = dividerHold(children, spec, index, own)
    // The layout draws again on every move, as what it holds changes size, so it is told to leave the drag's sizes
    if (own) split.dataset.dragged = ''
    track(start, (event, dragging) => {
      held.move(spec.direction === 'row' ? event.clientX - start.clientX : event.clientY - start.clientY, dragging)
      theLayers.schedule()
    }, (_event, how) => {
      delete split.dataset.dragged
      const sizes = held.end(how)
      if (sizes !== null) ui.resized(owner, surface, node, sizes)
      else theLayers.schedule()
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
    theDrawer.tellShortcuts()
    applyTheme()
    theLayers.changed()
    drawMenuSoon()
  }

  // The picked theme's variables on the base and lifted layers only, never the core layer
  let themed: string[] = []
  function applyTheme(): void {
    // The sheet draws dark, and light under this mark, which the tokens read below follow
    const look = settings.look
    document.documentElement.dataset.theme = look
    const spec = declared.find(plugin => plugin.plugin === settings.value.theme)?.theme ?? null
    const { variables, editorFallback } = themeStyle(spec, look)
    themeFallback = editorFallback
    for (const target of [element('base'), element('editors')]) {
      for (const name of themed) target.style.removeProperty(name)
      for (const [name, value] of Object.entries(variables)) target.style.setProperty(name, value)
    }
    themed = Object.keys(variables)
    // What the page draws with, each token and the editor's link color as the theme or shell.css set them, offered to the
    // frames and to main, which serves it at the root of each frame's ticket
    const drawn = getComputedStyle(element('editors'))
    const offer: Record<string, string> = {}
    for (const name of [...tokenNames, 'color-editor-link']) {
      const value = drawn.getPropertyValue(`--hetu-${name}`).trim()
      if (value !== '') offer[`--hetu-${name}`] = value
    }
    theFrames.theme(offer)
  }

  settings.onChange = () => {
    theDrawer.tellShortcuts()
    applyTheme()
    theLayers.favorites = settings.value.favorites
    theLayers.changed()
    drawMenu()
  }

  // ---- the views menu, in the core layer

  let menuQueued = false
  function menuData(): MenuData {
    const name = (id: string) => declared.find(plugin => plugin.plugin === id)?.name ?? id
    const shown = theLayers.shownViews()
    return {
      look: settings.look,
      themes: declared.filter(plugin => plugin.theme !== null).map(plugin => ({ id: plugin.plugin, name: plugin.name })),
      theme: settings.value.theme,
      themeFallback,
      views: declared.flatMap(plugin => Object.entries(plugin.views).map(([view, spec]) => {
        const key = `${plugin.plugin}/${view}`
        const first = ui.views.all().find(held => held.owner === plugin.plugin && held.view === view && held.first) ?? null
        return {
          key, name: plugin.plugin, title: spec.title, item: spec.kind === 'item',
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
      drawMenu()
    })
  }

  // At once where the human picked, so the next key on a select moves from what they picked
  function drawMenu(): void {
    if (store.snapshot().layer === 'menu') store.setMenu(menuData())
  }

  const menuActs: MenuActs = {
    pickLook: look => void settings.pickLook(look),
    pickTheme: id => void settings.pickTheme(id),
    favorite: (key, on) => void settings.favorite(key, on),
    show: instance => ui.openView(instance),
    hide: instance => ui.closeView(instance),
    ownKey: (key, plugin) => void settings.ownKey(key, plugin),
  }

  // What the layer that opened shows, read before it is drawn
  function layerOpened(layer: Layer | null): void {
    if (layer === 'menu') drawMenu()
    else if (layer === 'raw') openRaw()
  }

  // Focus in the note or, with it not on screen, on the title
  function focusNote(): void {
    const { current } = store.snapshot()
    if (current === null || views.windowBox(current) === null) title.current?.focus()
    else views.focus()
  }

  // How many times the human pressed, typed a key, put in text or moved focus, in a frame included
  let acts = 0
  // Focus the page is moving by itself: to rest on the title as an open hid what held it, back from a frame, or into a
  // view its shortcut opened and out of it at Escape. A move inside another is the outer one's
  let moving: 'rest' | 'back' | 'shortcut' | null = null
  function moveFocus(why: 'rest' | 'back' | 'shortcut', move: () => void): void {
    const outer = moving
    moving = outer ?? why
    move()
    moving = outer
  }

  const shortcutViews = new ShortcutViews({ ui, layers: theLayers, mac, move: focus => moveFocus('shortcut', focus), toNote: () => toNote(), drawer: theDrawer, frames: theFrames, rest: () => title.current?.focus() })

  // ---- the note on screen

  // The note the human picked, by its tab or an open, in main with focus and no layer over it
  function showNote(id: string): void {
    ui.noteOpened()
    views.show(id)
    store.setLayer(null)
  }

  // A draft offered before the notice and not answered is offered again in its place
  function endNotice(id: string): void {
    store.dropNotice(id)
    notes?.offerAgain(id)
  }

  // What a press in the note bar does, about the note it named
  const noteActions: Record<NoteAction, (id: string) => void> = {
    restore: id => {
      theNotes.restore(id)
      store.dropNotice(id)
    },
    // Another draft of the note may be offered once this one is gone
    discard: id => {
      store.dropNotice(id)
      void theNotes.discard(id)
    },
    reload: id => {
      store.dropNotice(id)
      void theNotes.reload(id).then(() => store.noteChanged(id))
    },
    'keep-mine': id => {
      theNotes.keepMine(id)
      endNotice(id)
    },
    dismiss: endNotice,
    'take-over': id => {
      const up = store.snapshot().notices.get(id)
      void theNotes.takeOver(id).then(saved => {
        if (saved !== null) settled(id, saved, up)
      })
    },
  }

  // Focus from a note bar button that went: to the layer over the note when one is open, else the note's editor or, with
  // it not on screen, the title. A key still held from the press isn't typed into what now has focus
  const title = createRef<HTMLElement>()
  function toNote(): void {
    const { layer } = store.snapshot()
    const open = layer === null ? null : document.getElementById(layer)
    if (open === null) focusNote()
    else open.focus()
    keepHeldKey()
  }

  // via names the plugin whose node or frame the human opened the note from, null for a plugin's own open, which isn't the
  // human's. reads judges the path the luoshu resolved. place is asked once the note is read or couldn't be. focus shows
  // the note in main with focus in it. stay shows it and leaves focus where it is, in the frame the human pressed in or
  // on its way there, or on the title when what held it went from main. behind puts it beside the others for the layout to
  // place, the current one staying current. It says nothing of a note that couldn't be opened
  async function openNote(path: string, via: string | null, reads?: (resolved: string) => Promise<boolean>, place: () => Clicked['place'] | Promise<Clicked['place']> = () => 'focus'): Promise<void> {
    try {
      const id = await theNotes.open(path, reads)
      const opened = views.instance(id)
      if (via !== null && opened !== undefined) void drawer?.humanOpened(opened, via)
      const at = await place()
      if (at === 'behind') {
        // With no note current nothing the human types can go astray, so it becomes current, still without focus
        if (views.current() === null) views.show(id, false)
        else theLayers.schedule()
        return
      }
      if (at === 'focus') return showNote(id)
      ui.noteOpened()
      views.show(id, false)
      await restFocus()
    } catch (err) {
      if (await place() === 'behind') return
      const { code, reason } = err as Partial<NoteRefused>
      store.setFailed(path, openFailedText(path, code ?? 'failed', reason))
    }
  }

  // The open can come before the page sees focus reach the frame the press was in. The body holds it until then, as it
  // does when that frame went, so focus is read a task later and rests on the title only once no press in a frame on
  // screen can still bring it there. The note gone from main hears no key meanwhile
  async function restFocus(): Promise<void> {
    for (let wait = 0; ; wait = FOCUS_WATCH_MS) {
      await pass(wait)
      // Placed by now, so the frame the press was in is hidden if main showed it
      const held = document.activeElement
      if (held === null || (held !== document.body && held.checkVisibility())) return
      if (!theFrames.pressOnItsWay()) return moveFocus('rest', () => title.current?.focus())
      if (held instanceof HTMLElement && held.localName !== 'iframe') held.blur()
    }
  }

  // A note dropped on the editor or opened by Enter in an input, which takes focus only if the human did nothing since,
  // when since was how many times they had acted
  function openSince(path: string, via: string, since: number, reads?: (resolved: string) => Promise<boolean>): Promise<void> {
    return openNote(path, via, reads, () => placeSince(() => acts, since))
  }

  // Every dirty note kept as a draft before hetu quits, so nothing typed in the last second is lost
  async function quit(): Promise<void> {
    await theNotes.keepAll()
    await link.call('app.quit')
  }

  async function save(): Promise<void> {
    const id = views.current()
    if (id === null) return
    const up = store.snapshot().notices.get(id)
    settled(id, await theNotes.save(id), up)
  }

  // A save that landed clears the note's notice, a draft's offer aside. up is the one that was up as the save began: one
  // told since stays while the note has unsaved text or is gone, but for a draft's offer, which save() tells over any but an
  // outside change's, and for a refused save's, told of a save before this one since each waits for the last
  function settled(id: string, saved: Awaited<ReturnType<Notes['save']>>, up: NoteNotice | undefined): void {
    const notice = store.snapshot().notices.get(id)
    const note = theNotes.opened.get(id)
    const ofSaveBefore = notice !== undefined && notice === note?.notSaved
    const holds = notice !== up && !ofSaveBefore && (note?.dirty === true || note?.gone === true)
    if (saved === 'saved' && notice?.kind !== 'draft' && !holds) endNotice(id)
    store.noteChanged(id)
    theLayers.schedule()
  }

  // ---- the raw view

  let rawQueued = false
  let rawAsked = 0

  async function drawRaw(): Promise<void> {
    const asked = ++rawAsked
    const shown = await raw.show(views.current(), store.snapshot().raw.pick)
    // A read that ends after a later one was asked is of a note the view no longer shows
    if (asked !== rawAsked) return
    store.setRaw({ title: shown === null ? 'Nothing written yet' : shown.path, text: shown === null ? '' : shown.text, recent: raw.recent() })
  }

  // Over the editor on screen, laid again each time the layers are placed
  function layRaw(): void {
    const at = element('stage').getBoundingClientRect()
    const current = views.current()
    const { left, top, width, height } = rawBox(current === null ? null : views.windowBox(current), { left: at.left, top: at.top, width: at.width, height: at.height })
    const held = store.snapshot().raw.box
    if (held.left !== left || held.top !== top || held.width !== width || held.height !== height) store.setRaw({ box: { left, top, width, height } })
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

  // The current note's text, until another is picked and again once another note is current
  function openRaw(): void {
    layRaw()
    pickRaw(null)
  }

  function pickRaw(pick: string | null): void {
    store.setRaw({ pick })
    void drawRaw()
  }

  for (const topic of ['luoshu.changed', 'luoshu.outside']) link.on(topic, drawRawSoon)

  // ---- the core keys, taken before CodeMirror, any view or any binding

  function coreKey(core: CoreKey): void {
    if (core === 'raw') store.toggle('raw')
    else if (core === 'save') void save()
    else void quit()
  }

  window.addEventListener('keydown', event => {
    const core = coreKeyOf(event, mac)
    if (core === null) return
    event.preventDefault()
    event.stopPropagation()
    if (event.repeat) return
    coreKey(core)
  }, true)

  ownEditsOnly(window)
  // What the human does after a click on a link mark, which ends the open it gave or the note's focus, or after a drop
  function acted(how: 'press' | 'key'): void {
    acts++
    theDrawer.acted(how)
  }
  window.addEventListener('pointerdown', event => {
    if (!event.isTrusted) return
    acted('press')
    theFrames.pagePressed()
  }, true)
  window.addEventListener('keydown', event => {
    if (keyActs(event, mac)) acted('key')
  }, true)
  for (const type of ['beforeinput', 'compositionstart']) window.addEventListener(type, event => void (textActs(event) && acts++), true)
  theFrames.onPress = () => acted('press')
  theFrames.acts = () => acts
  shortcutViews.watch(window)

  // A key outside the editors and the core layer: the focused view's own bindings, then the global ones. In an editor
  // CodeMirror's own keymaps come first and hand the rest to the bindings themselves
  window.addEventListener('keydown', event => {
    if (event.defaultPrevented || !event.isTrusted) return
    const active = document.activeElement
    if (active === null || active.closest('.cm-editor, #page-layers') !== null || shortcutViews.takeEscape(event, active)) return
    const name = bindingKey(event, mac)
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

  // ---- each plugin's port to the bridge, from main through the preload

  onOwnMessage<{ hetu?: unknown, plugin?: unknown, incarnation?: unknown, key?: unknown, url?: unknown, edit?: unknown, moves?: unknown, press?: { down?: unknown, x?: unknown, y?: unknown }, pushed?: unknown }>((data, event) => {
    // Each key main took or let go on to a frame, which the page never hears as one
    if (data?.hetu === 'key' || data?.hetu === 'view-key' || data?.hetu === 'key-dropped' || data?.hetu === 'frame-key') acts++
    // A core key main took before any frame could, since a frame with focus would hear it first
    if (data?.hetu === 'key' && typeof data.key === 'string' && (CORE_KEY_NAMES as readonly string[]).includes(data.key)) return coreKey(data.key as CoreKey)
    // Undo or Redo picked from the Edit menu. Outside a note main does the browser's own, which ownEditsOnly hears first
    if (data?.hetu === 'edit') {
      if (data.edit !== 'undo' && data.edit !== 'redo') return
      acts++
      if (!views.history(data.edit)) window.postMessage({ hetu: 'own-edit', edit: data.edit }, location.origin)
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
    // A view's shortcut main took out of a plugin's frame
    if (data?.hetu === 'shortcut') {
      acted('key')
      return shortcutViews.taken(data.key, data.moves)
    }
    // A key main dropped on its way to a frame focus wasn't let into, so focus leaves that frame now
    if (data?.hetu === 'key-dropped') return theFrames.keyDropped()
    // A press main saw, a frame's own included, which the page alone never hears
    if (data?.hetu === 'press') return theFrames.pushed(data.press)
    if (data?.hetu === 'presses-pushed') return theFrames.answered(data.pushed)
    if (typeof data?.plugin !== 'string' || typeof data.incarnation !== 'number') return
    const port = event.ports[0]
    if (data.hetu === 'drawer' && port !== undefined) theDrawer.connect(data.plugin, data.incarnation, port as unknown as PortLike)
    else if (data.hetu === 'drawer-end') theDrawer.end(data.plugin, data.incarnation)
  })

  link.on('core.status', () => void readViews())
  link.on('core.security', () => void readViews())

  // A frame that took focus on its own gives it back, to the view a shortcut opened when it was there and else to the
  // note, and the core records it. The page sees focus leave its own document for a frame as a blur. It goes to the title
  // while main hasn't said whose focus it was, and from a frame that took it late, on the human's last press in it
  theFrames.onBack = to => moveFocus('back', () => shortcutViews.takeBack(to) || (to === 'note' ? views.focus() : title.current?.focus()))
  theFrames.onTheft = url => void link.call('editor.focusTaken', { url })
  // Main told the frame focus is let into, through the preload, so it drops keys headed for any other frame, and where
  // the frames sit, so it tests each press itself
  theFrames.onLetIn = (url, seen, moves) => {
    if (url !== null) shortcutViews.frameLetIn()
    window.postMessage({ hetu: 'focus-let-in', url, seen, moves }, location.origin)
  }
  theFrames.onAsk = ask => presses?.ask(ask)
  theFrames.onPlaced = places => window.postMessage({ hetu: 'frames-at', places }, location.origin)
  // Anything drawn outside the layers the layout places may sit over a frame, so main hears of it again
  watchOver(document.body, [element('base'), element('editors')], () => theFrames.overChanged())
  theFrames.onOpen = (owner, path, human, dropped) => {
    if (!human) void theDrawer.frameOpen(owner, path).catch(() => { /* refused: nothing opens, as for editor.open */ })
    else if (dropped === null) void openNote(path, owner, undefined, () => 'stay')
    else void openSince(path, owner, dropped, ui.resolvedReads(owner))
  }
  theFrames.reaches = (owner, path) => theDrawer.frameReaches(owner, path)
  window.addEventListener('blur', () => theFrames.focusMoved())
  document.addEventListener('focusin', () => {
    if (moving === null) acts++
    theFrames.focusMoved(moving === null || moving === 'shortcut' ? 'human' : moving)
  })

  // ---- the page's own DOM, drawn again as what it shows in the store changes

  // Drawn at once, so the stage is first placed under it
  const coreLayer = createRoot(element('core-layer'))
  flushSync(() => coreLayer.render(createElement(CoreLayer, {
    store, shell, title, views: createRef<HTMLButtonElement>(), act: (id, action) => noteActions[action](id), toNote, layers: { openLayers, menu: menuActs, pickRaw }, windowState: new WindowState(link),
  })))
  openLayers.start()
  // The tabs are drawn by placing
  store.watch(state => state.names, () => theLayers.schedule())
  store.watch(state => state.layer, layerOpened)
  store.watch(state => state.current, () => {
    store.setRaw({ pick: null })
    drawRawSoon()
  })
  // Any name a note has changes with its path and its unsaved state, so the store tells of each
  const shownNote = ({ current }: EditorState) => (current === null ? undefined : theNotes.opened.get(current))
  // The window's title. Control characters and the marks that set the direction of text could reorder or hide what the
  // system draws around a name, so each is U+FFFD
  store.watch(state => {
    const path = shownNote(state)?.path
    const name = path?.slice(path.lastIndexOf('/') + 1).replace(/\.md$/, '').replace(/[\p{Cc}\p{Bidi_Control}]/gu, '\ufffd')
    return name === undefined ? 'hetu' : `${name} - hetu`
  }, title => {
    document.title = title
  })
  // Main told through the preload, for macOS's edited dot
  store.watch(state => shownNote(state)?.dirty === true, edited => window.postMessage({ hetu: 'edited', edited }, location.origin))

  if (mac) element('raw-key').textContent = '⌘/'
  shell.start()
  theNotes.start()
  theDrawer.start()
  raw.start()
  // A change made in the last moments is written as the page goes
  window.addEventListener('pagehide', () => void settings.writeArrangement())
  void settings.load().then(() => {
    ui.arrangementLoaded(settings.arrangement)
    // The notes holding drafts open beside whatever the human works in, with no focus. The one kept last becomes current
    // only with none current, and one that came late never takes the place of a view in front in main
    void theNotes.reopen((id, late) => {
      if (late && ui.viewInMain()) theLayers.schedule()
      else if (views.current() === null) views.show(id, false)
    })
    return readViews()
  })
  theLayers.place()
}

if (bridge !== undefined) start(bridge)
