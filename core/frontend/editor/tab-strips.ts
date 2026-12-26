import { keepHeldKey } from './acts.ts'
import { Layer, type OpenLayers } from '../ui/open-layers.ts'
import type { Rect } from './drag.ts'
import { lay } from './lay.ts'
import type { TabLabel } from './tab-name.ts'
import { arrange, middleCut, noteWidths, viewWidths, type Measure, type TabIn } from './tab-strip.ts'

// A strip of tabs as the window draws it, over the box its caller gives: its tabs hug their names and give way together and
// the ones past the room go behind +n and a list the core draws. The layout places the strip and learns nothing of the
// names, so a plugin's layout can neither move nor read a note's tab. Every name is drawn as text

// What a title says: a view by its owner's id and its own name, or a note
export type TitleText = { kind: 'view', owner: string, name: string } | { kind: 'note', note: TabLabel | null }

export type Tab = { id: string, element: HTMLElement, title: TitleText, at: Rect, current: boolean, pick: () => void }

const markOf = (note: TabLabel) => (note.gone ? 'GONE' : note.unsaved ? 'unsaved' : null)

function part(className: string, words: string, status?: string): HTMLSpanElement {
  const span = document.createElement('span')
  span.className = className
  span.textContent = words
  if (status !== undefined) span.dataset.status = status
  return span
}

// A note's mark, GONE saying the text is unsaved already
const markPart = (mark: string) => part(mark === 'GONE' ? 'tab-mark' : 'tab-mark tab-unsaved', mark, mark === 'GONE' ? 'warn' : undefined)

// A title's words in its element, drawn again only when they changed, so a name the strip cut stays cut
export function drawTitle(element: HTMLElement, title: TitleText): void {
  const key = JSON.stringify(title)
  if (element.dataset.drawn === key) return
  element.dataset.drawn = key
  if (title.kind === 'view') {
    // The owner's id comes first, so it is the last a cut reaches
    element.replaceChildren(part('tab-viewname', `${title.owner} · ${title.name}`))
    element.title = `${title.owner} · ${title.name}`
    return
  }
  const { note } = title
  element.title = note?.path ?? ''
  // Said on the element too, as a GONE tab shows that word in place of unsaved
  element.toggleAttribute('data-unsaved', note?.unsaved === true)
  if (note === null) return element.replaceChildren()
  // The name is one run in its own direction, so a right to left name stays one run when cut
  const name = part('tab-name', note.file)
  name.dir = 'auto'
  // The word close is no button: the tab is the one control
  const close = part('tab-close', 'close')
  close.setAttribute('aria-hidden', 'true')
  const mark = markOf(note)
  element.replaceChildren(...note.folder === '' ? [] : [part('tab-folder', note.folder)], name, ...mark === null ? [] : [markPart(mark)], close)
}

type Hidden = { of: string, title: TitleText, pick: () => void }

type Held = { button: HTMLButtonElement, hidden: Hidden[] }

export class TabStrips {
  private readonly layers: OpenLayers
  private readonly held = new Map<HTMLElement, Held>()
  // The list +n opens, on the body so nothing a plugin draws and no row of the page's own covers it
  private list: { strip: HTMLElement, element: HTMLElement, closed: () => void } | null = null
  // The widths each strip laid last, by tab, and the strips that keep them until the pointer leaves
  private readonly laid = new Map<HTMLElement, ReadonlyMap<string, number>>()
  private readonly keeping = new Map<HTMLElement, ReadonlyMap<string, number>>()
  private canvas: CanvasRenderingContext2D | null = null
  private measure: Measure = text => text.length * 7

  // changed is called when the widths need measuring again
  constructor(layers: OpenLayers, changed: () => void) {
    this.layers = layers
    // Tabs are measured in the face they are drawn in, so a face that arrives late lays them again
    document.fonts?.addEventListener?.('loadingdone', changed)
    window.addEventListener('pointermove', ({ clientX, clientY }) => {
      for (const strip of this.keeping.keys()) {
        const at = strip.getBoundingClientRect()
        if (clientX >= at.left && clientX <= at.right && clientY >= at.top && clientY <= at.bottom) continue
        this.keeping.delete(strip)
        changed()
      }
    }, { capture: true, passive: true })
  }

  // A press on a tab's close: the tabs left keep their widths while the pointer stays in the strip, so tabs cut to one
  // width bring the next close under it (Chrome)
  hold(id: string): void {
    for (const [strip, widths] of this.laid) if (widths.has(id)) this.keeping.set(strip, widths)
  }

  // The face the tabs are drawn in, read from one of them
  measuring(sample: HTMLElement): void {
    this.canvas ??= document.createElement('canvas').getContext('2d')
    const context = this.canvas
    if (context === null) return
    const style = getComputedStyle(sample)
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
    this.measure = text => context.measureText(text).width
  }

  // A strip's tabs laid over its box: each at its width, in order, the ones past the room hidden and told by +n
  lay(strip: HTMLElement, tabs: readonly Tab[], box: Rect): void {
    const { measure } = this
    const ch = measure('0')
    const sized = tabs.map(tab => {
      if (tab.title.kind === 'view') return { tab, note: null, shown: '', ...viewWidths(tab.title.owner, tab.title.name, measure), fixed: 0, name: 0, folder: 0 }
      const note = tab.title.note
      const shown = note?.short ?? ''
      return { tab, note, shown, ...noteWidths({ name: shown, folder: note?.folder ?? '', mark: note === null ? null : markOf(note) }, measure) }
    })
    // The room of the +n button and a cell before it
    const more = Math.ceil(measure(`[ +${tabs.length}… ]`)) + 1
    // A view's tab is also what a person drags it by, so a strip of views only keeps every one. In a strip with notes in it
    // a view may go behind +n as a note does
    const views = tabs.every(tab => tab.title.kind === 'view')
    const arranged = arrange(
      sized.map((each): TabIn => ({ id: each.tab.id, natural: each.natural, least: each.least, current: each.tab.current })),
      box.width, more + ch, views && tabs.length === 1, views, this.keeping.get(strip),
    )
    const widths = new Map(arranged.shown.map(each => [each.id, each.width]))
    this.laid.set(strip, widths)
    let left = box.left
    const hidden: Hidden[] = []
    for (const { tab, note, shown, fixed, name, folder } of sized) {
      const width = widths.get(tab.id)
      if (width === undefined) {
        lay(tab.element, null)
        hidden.push({ of: tab.element.dataset.of ?? '', title: tab.title, pick: tab.pick })
        continue
      }
      const span = note === null ? null : tab.element.querySelector<HTMLElement>('.tab-name')
      if (note !== null && span !== null) {
        // The folder gives way first. In a tab held under its least the folder goes whole before the name is cut further
        const cut = middleCut(shown, Math.max(width - fixed - folder, Math.min(name, width - fixed)), measure)
        if (span.textContent !== cut) span.textContent = cut
      }
      lay(tab.element, { left, top: tab.at.top, width, height: tab.at.height })
      left += width
    }
    this.more(strip, tabs, hidden, { left: box.left + box.width - more, top: tabs[0]!.at.top, width: more, height: tabs[0]!.at.height })
  }

  // The button at a strip's end that opens the tabs past its room
  private more(strip: HTMLElement, tabs: readonly Tab[], hidden: Hidden[], at: Rect): void {
    let held = this.held.get(strip)
    if (hidden.length === 0) return this.drop(strip)
    if (held === undefined) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'tab-more'
      button.setAttribute('aria-haspopup', 'menu')
      button.setAttribute('aria-expanded', 'false')
      const open = () => this.open(strip)
      button.addEventListener('click', event => {
        if (!event.isTrusted) return
        if (this.list?.strip === strip) this.close()
        else open()
      })
      button.addEventListener('keydown', event => {
        if (!event.isTrusted) return
        // An Enter still held from a pick would press the button again and open the list once more
        if (event.repeat && event.key === 'Enter') return event.preventDefault()
        if (event.key !== 'ArrowDown') return
        event.preventDefault()
        open()
      })
      held = { button, hidden }
      this.held.set(strip, held)
    }
    const { button } = held
    held.hidden = hidden
    const text = `+${hidden.length}`
    if (button.textContent !== text) button.textContent = text
    button.setAttribute('aria-label', `${hidden.length} more tab${hidden.length === 1 ? '' : 's'}`)
    // After the strip's titles in the page, so Tab goes from the tab to it. A focused button isn't moved, which would blur it
    const siblings = new Set<Element>(tabs.map(tab => tab.element))
    const last = [...(tabs[0]!.element.parentElement?.children ?? [])].filter(each => siblings.has(each)).at(-1)
    if (last !== undefined && button.previousElementSibling !== last && document.activeElement !== button) last.after(button)
    lay(button, at)
    if (this.list?.strip === strip) this.fill()
  }

  private open(strip: HTMLElement): void {
    const held = this.held.get(strip)
    if (held === undefined) return
    if (this.list?.strip !== strip) {
      this.close()
      const element = document.createElement('div')
      element.id = 'tab-more-list'
      element.className = 'float'
      element.setAttribute('role', 'menu')
      element.setAttribute('aria-label', 'Tabs past the room')
      element.addEventListener('keydown', event => this.listKey(event))
      // Held to the window's rules for a layer: Escape and a press outside it, in a frame too, close it
      const layer = new Layer()
      layer.content = element
      layer.trigger = held.button
      layer.close = () => this.close()
      this.list = { strip, element, closed: this.layers.opened(layer) }
      document.body.append(element)
      this.fill()
      held.button.setAttribute('aria-expanded', 'true')
    }
    this.list?.element.querySelector<HTMLElement>('[role="menuitem"]')?.focus()
  }

  private listKey(event: KeyboardEvent): void {
    const rows = [...this.list?.element.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    const to = event.key === 'ArrowDown' ? (at + 1) % rows.length : event.key === 'ArrowUp' ? (at - 1 + rows.length) % rows.length
      : event.key === 'Home' ? 0 : event.key === 'End' ? rows.length - 1 : null
    if (to !== null) {
      event.preventDefault()
      rows[to]?.focus()
    } else if (event.key === 'Tab') {
      event.preventDefault()
      const button = this.list === null ? undefined : this.held.get(this.list.strip)?.button
      this.close()
      button?.focus()
    }
  }

  // The list's rows are the strip's hidden tabs, each a press on the tab it names, under the +n button
  private fill(): void {
    const list = this.list
    const held = list === null ? undefined : this.held.get(list.strip)
    if (list === null || held === undefined) return
    const key = JSON.stringify(held.hidden.map(each => [each.of, each.title]))
    if (list.element.dataset.drawn !== key) {
      list.element.dataset.drawn = key
      // Rows drawn again keep the keys on the same note's row, else at the same place
      const focused = [...list.element.children].indexOf(document.activeElement as Element)
      const of = (list.element.children[focused] as HTMLElement | undefined)?.dataset.of
      list.element.replaceChildren(...held.hidden.map((each, at) => {
        const row = document.createElement('div')
        row.setAttribute('role', 'menuitem')
        row.tabIndex = -1
        row.dataset.of = each.of
        if (each.title.kind === 'view') row.append(part('tab-viewname', `${each.title.owner} · ${each.title.name}`))
        else if (each.title.note !== null) {
          const { folder, file } = each.title.note
          const name = part('tab-name', `${folder}${file}`)
          name.dir = 'auto'
          const mark = markOf(each.title.note)
          row.replaceChildren(name, ...mark === null ? [] : [markPart(mark)])
        }
        // Read when pressed, as the strip may have been laid since the row was drawn
        const pick = () => {
          const picked = this.held.get(list.strip)?.hidden[at]
          this.close()
          picked?.pick()
        }
        row.addEventListener('click', event => {
          if (event.isTrusted) pick()
        })
        row.addEventListener('keydown', event => {
          if (!event.isTrusted || (event.key !== 'Enter' && event.key !== ' ')) return
          event.preventDefault()
          if (event.repeat) return
          keepHeldKey()
          pick()
        })
        return row
      }))
      if (focused >= 0) {
        const drawn = [...list.element.children] as HTMLElement[]
        ;(drawn.find(row => row.dataset.of === of) ?? drawn[Math.min(focused, drawn.length - 1)])?.focus()
      }
    }
    const at = held.button.getBoundingClientRect()
    list.element.style.left = `${Math.max(0, at.right - list.element.offsetWidth)}px`
    list.element.style.top = `${at.bottom}px`
    list.element.style.maxHeight = `${Math.max(0, window.innerHeight - at.bottom)}px`
  }

  close(): void {
    const list = this.list
    if (list === null) return
    this.list = null
    list.closed()
    list.element.remove()
    this.held.get(list.strip)?.button.setAttribute('aria-expanded', 'false')
  }

  private drop(strip: HTMLElement): void {
    if (this.list?.strip === strip) this.close()
    this.held.get(strip)?.button.remove()
    this.held.delete(strip)
  }

  // The strips the layout no longer has lose their +n and their widths
  forgetBut(strips: ReadonlySet<HTMLElement>): void {
    for (const strip of [...this.held.keys()]) if (!strips.has(strip)) this.drop(strip)
    for (const widths of [this.laid, this.keeping]) for (const strip of widths.keys()) if (!strips.has(strip)) widths.delete(strip)
  }
}
