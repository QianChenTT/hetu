import type { Payload } from '../../api/ui.ts'
import { accepts, type Rect, fraction, track, zoneAt } from './drag.ts'
import { dividerHold, splitChildren, taggedOf } from './draw.ts'
import type { Layers } from './layers.ts'
import { LAYOUT_OWNER, type UiPort } from './ui-port.ts'

// The page's drags from the press to the drop: a view's title onto a zone, a node's payload onto a node or an editor and
// a split's divider. What each shows on the way is drawn here, the rules with no DOM are in drag.ts

type DragParts = {
  ui: UiPort
  layers: Pick<Layers, 'zones' | 'treeOf' | 'schedule'>
  stage: HTMLElement
  ghost: HTMLElement
  mark: HTMLElement
  zoneOutlines: HTMLElement
  // A note's path clicked on a node of the owner's, or dropped on an editor
  picked(path: string, owner: string): void
  dropped(path: string, owner: string): void
}

export class PageDrags {
  private readonly parts: DragParts

  constructor(parts: DragParts) {
    this.parts = parts
  }

  // Where the pointer is on the stage
  private onStage(event: PointerEvent): { x: number, y: number } {
    const { stage } = this.parts
    const box = stage.getBoundingClientRect()
    return { x: event.clientX - box.left, y: event.clientY - box.top }
  }

  private showAt(target: HTMLElement, box: { left: number, top: number, width: number, height: number } | null): void {
    const { stage } = this.parts
    target.hidden = box === null
    if (box === null) return
    const at = stage.getBoundingClientRect()
    target.style.left = `${at.left + box.left}px`
    target.style.top = `${at.top + box.top}px`
    target.style.width = `${box.width}px`
    target.style.height = `${box.height}px`
  }

  // What is dragged, by its words beside the pointer
  private moveGhost(event: PointerEvent, text: string): void {
    const { ghost } = this.parts
    ghost.textContent = text
    ghost.hidden = false
    ghost.style.left = `${event.clientX + 12}px`
    ghost.style.top = `${event.clientY + 12}px`
  }

  // A view's title dragged onto one of the layout's zones. The zones light up as the pointer moves with no worker asked,
  // and only the drop goes to the layout
  view(instance: string, start: PointerEvent): void {
    const { ui, layers, ghost, mark, zoneOutlines } = this.parts
    const held = ui.views.get(instance)
    if (held === null || ui.drawing() === null) return
    const text = `${ui.views.name(held.owner)} · ${held.spec.title}`
    let zones = layers.zones()
    let outlined = ''
    track(start, (event, dragging) => {
      if (!dragging) return
      this.moveGhost(event, text)
      const at = this.onStage(event)
      // Read again on each move, so a layout drawn again mid-drag is outlined and hit where it is now
      zones = layers.zones()
      const drawn = JSON.stringify(zones.map(zone => [zone.zone, zone.rect]))
      if (drawn !== outlined) {
        outlined = drawn
        this.outlineZones(zones)
      }
      this.showAt(mark, zoneAt(zones, at.x, at.y)?.rect ?? null)
    }, (event, how) => {
      ghost.hidden = true
      mark.hidden = true
      zoneOutlines.hidden = true
      zoneOutlines.replaceChildren()
      if (how !== 'drop') return
      const at = this.onStage(event)
      const zone = zoneAt(zones, at.x, at.y)
      if (zone === null) return
      const where = fraction(zone.rect, at.x, at.y)
      ui.viewDropped(instance, zone.zone, where.x, where.y)
    })
  }

  // Every zone outlined and named, so the human sees where a view can go. A name sits outside a zone too thin to hold it:
  // above a short one, to the left of one at the stage's right edge
  private outlineZones(zones: readonly { zone: string, rect: Rect }[]): void {
    const { stage, zoneOutlines } = this.parts
    const width = stage.clientWidth
    zoneOutlines.replaceChildren(...zones.map(zone => {
      const box = document.createElement('div')
      box.className = 'drop-zone'
      if (zone.rect.height < 24) box.classList.add('short')
      if (zone.rect.left + 96 > width) box.classList.add('at-right')
      const name = document.createElement('span')
      name.textContent = zone.zone
      box.append(name)
      this.showAt(box, zone.rect)
      return box
    }))
    zoneOutlines.hidden = zones.length === 0
  }

  // What a payload would land on under the pointer: an editor for a note's path, or a node that accepts it
  private dropTarget(event: PointerEvent, payload: Payload): { editor: true } | { owner: string, surface: string, node: string, element: HTMLElement } | null {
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
  payload(owner: string, payload: Payload, start: PointerEvent): void {
    const { ui, stage, ghost, mark, picked, dropped } = this.parts
    track(start, (event, dragging) => {
      if (!dragging) return
      this.moveGhost(event, payload.value)
      const target = this.dropTarget(event, payload)
      if (target === null) this.showAt(mark, null)
      else if ('editor' in target) this.showAt(mark, { left: 0, top: 0, width: stage.clientWidth, height: stage.clientHeight })
      else {
        const box = target.element.getBoundingClientRect()
        const at = stage.getBoundingClientRect()
        this.showAt(mark, { left: box.left - at.left, top: box.top - at.top, width: box.width, height: box.height })
      }
    }, (event, how) => {
      ghost.hidden = true
      mark.hidden = true
      if (how === 'click') {
        if (payload.type === 'note') picked(payload.value, owner)
        return
      }
      if (how !== 'drop') return
      const target = this.dropTarget(event, payload)
      if (target === null) return
      if ('editor' in target) dropped(payload.value, owner)
      else ui.nodeEvent(target.owner, target.surface, target.node, 'drop', undefined, payload)
    })
  }

  // A split's divider moved by the drawer while the pointer moves. The owner hears the sizes once it is released
  divider(owner: string, surface: string, node: string, index: number, start: PointerEvent, split: HTMLElement): void {
    const { ui, layers } = this.parts
    const spec = layers.treeOf(owner, surface).node(node)
    if (spec?.kind !== 'split') return
    const children = splitChildren(split)
    const own = owner === LAYOUT_OWNER
    const held = dividerHold(children, spec, index, own)
    // The layout draws again on every move, as what it holds changes size, so it is told to leave the drag's sizes
    if (own) split.dataset.dragged = ''
    track(start, (event, dragging) => {
      held.move(spec.direction === 'row' ? event.clientX - start.clientX : event.clientY - start.clientY, dragging)
      layers.schedule()
    }, (_event, how) => {
      delete split.dataset.dragged
      const sizes = held.end(how)
      if (sizes !== null) ui.resized(owner, surface, node, sizes)
      else layers.schedule()
    })
  }
}
