import type { FramePlace } from '../../api/ui-limits.ts'

// What a press on the page could land on from the frames' layer up, as main is told it, with no DOM of its own so it
// runs in tests. The frames sit in the lifted layer with the views, the titles and the editors. A box drawn later in
// that layer, or anything drawn over the layer, takes a press inside it before a frame under it does. Nothing here
// lists the page's widgets: the boxes are read from the page as it is drawn, so a menu, a popover or a dialog added
// later counts without a word here. Where reading the page leaves a doubt the box of anything but a frame is taken as
// wider, never narrower, since a box too wide only ends a frame's let-in early. A frame's own is no wider than what is
// seen of it, or a press beside that would keep it let in

// The computed style a box is read from
export type Styled = Pick<CSSStyleDeclaration, 'display' | 'position' | 'pointerEvents' | 'visibility' | 'overflowX' | 'overflowY' | 'contain' | 'zIndex'>
  & Partial<Pick<CSSStyleDeclaration, 'clipPath' | 'opacity' | keyof typeof uncut>>
type Edges = { left: number, top: number, right: number, bottom: number }

const everywhere: Edges = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity }
const edgesOf = (element: Element): Edges => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { left, top, right: left + width, bottom: top + height }
}
const within = (a: Edges, b: Edges): Edges => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) })
const empty = (edges: Edges) => !(edges.right > edges.left && edges.bottom > edges.top)
const inside = (a: Edges, b: Edges) => a.left >= b.left && a.top >= b.top && a.right <= b.right && a.bottom <= b.bottom
const placeOf = (url: string | null, edges: Edges): FramePlace => ({ url, left: edges.left, top: edges.top, width: edges.right - edges.left, height: edges.bottom - edges.top })
// A z-index of auto paints with 0
const zOf = (styled: Styled) => Number.parseInt(styled.zIndex, 10) || 0
// In the top layer (a modal dialog, an open popover, a fullscreen element) it paints above every clip, so only the page
// bounds it. A browser without one of the selectors counts as not in it, which the clips would then narrow, so each is
// asked on its own
const topLayerSelectors = [':modal', ':popover-open', ':fullscreen']
export const inTopLayer = (element: Element): boolean => topLayerSelectors.some(selector => {
  try {
    return typeof element.matches === 'function' && element.matches(selector)
  } catch {
    return false
  }
})
const clipsAll = (styled: Styled) => /\b(paint|strict|content)\b/.test(styled.contain ?? '')
// What a frame, or an element holding one, has as its computed style while nothing but clip-path and overflow cuts it
// and its box is measured in the page's own pixels, unturned
const uncut = { clip: 'auto', borderRadius: '0px', transform: 'none', rotate: 'none', scale: 'none', zoom: '1' } as const
const insetPx = /^inset\((-?[\d.]+px(?: -?[\d.]+px){0,3})\)$/

// The part of seen that element's own cuts leave, null where they can't be read: any clip-path but an inset in pixels,
// which is what the page itself cuts with, or a style that cuts, turns or scales otherwise. The same goes for an element
// that is inert, which takes no press, and one faded to nothing: Chromium still gives a frame nobody sees the press, so its
// let-in would hold for keys nobody sees land. Neither is said by the frame's own style where what holds it is so
function cutBy(seen: Edges, element: Element, styled: Styled): Edges | null {
  if ((element as HTMLElement).inert === true || Number(styled.opacity ?? 1) === 0) return null
  if (Object.entries(uncut).some(([name, value]) => (styled[name as keyof typeof uncut] ?? value) !== value)) return null
  const box = edgesOf(element)
  const shown = clipsAll(styled) || styled.overflowX !== 'visible' || styled.overflowY !== 'visible' ? within(seen, box) : seen
  const clipPath = styled.clipPath ?? 'none'
  if (clipPath === 'none') return shown
  const insets = insetPx.exec(clipPath)?.[1]?.split(' ').map(Number.parseFloat)
  if (insets === undefined) return null
  // Sides left out are as CSS fills them in
  const [top = 0, side = top, bottom = top, other = side] = insets
  return within(shown, { left: box.left + other, top: box.top + top, right: box.right - side, bottom: box.bottom - bottom })
}

// Whether a press inside a frame's box goes to it. Both are inherited, so the frame's own style says what holds it too
const takesPress = (styled: Styled) => styled.pointerEvents !== 'none' && styled.visibility === 'visible'

// Every box from the frames' layer up, the lowest first. lifted is the layer holding the frames, laid over the whole
// stage that clips it, urlOf names the frame an element is, null for anything else
export function placesOf(lifted: Element, urlOf: (element: Element) => string | null, style: (element: Element) => Styled = element => getComputedStyle(element), topLayer: (element: Element) => boolean = inTopLayer): FramePlace[] {
  const stage = lifted.parentElement
  const view = lifted.ownerDocument?.defaultView
  const page: Edges = view == null ? everywhere : { left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight }
  const clip = within(page, edgesOf(stage ?? lifted))
  const boxes: FramePlace[] = []
  // The layer's own children in the order they are drawn: by z-index, then as they stand. Each is clipped to its own box,
  // as the stylesheet holds every child of the layer
  const drawn = [...lifted.children].map((element, at) => ({ element, at, styled: style(element) }))
    .filter(({ styled }) => styled.display !== 'none')
    .sort((a, b) => zOf(a.styled) - zOf(b.styled) || a.at - b.at)
  // What the layer and all that holds it leave to see of a frame, null where that can't be read
  let open: Edges | null = clip
  if (drawn.some(({ element }) => urlOf(element) !== null)) {
    for (let holder: Element | null = lifted; holder !== null && open !== null; holder = holder.parentElement) open = cutBy(open, holder, style(holder))
  }
  for (const { element, styled } of drawn) {
    const edges = within(edgesOf(element), clip)
    const url = urlOf(element)
    const seen = url === null || open === null || !takesPress(styled) ? null : cutBy(within(edges, open), element, styled)
    // A frame that takes no press, or of which that can't be read, has no box of its own, so any press ends its let-in, and
    // stands over what is under it as anything else does
    if (url !== null && seen !== null) {
      if (!empty(seen)) boxes.push(placeOf(url, seen))
    } else if (!empty(edges)) boxes.push(placeOf(null, edges))
  }
  // Over the layer: what the stage holds drawn above it, then the rest of the page outside the stage, which the stage
  // doesn't clip. Anything outside it is taken as drawn over the frames, which the frames' own clip makes so where they
  // meet
  const over: Edges[] = []
  if (stage !== null) {
    const layer = zOf(style(lifted))
    const siblings = [...stage.children]
    const own = siblings.indexOf(lifted)
    siblings.forEach((sibling, at) => {
      const z = zOf(style(sibling))
      if (sibling !== lifted && (z > layer || (z === layer && at > own))) walk(sibling, clip, clip, style, over, null, topLayer, page)
    })
  }
  const body = lifted.ownerDocument?.body
  if (body != null) for (const child of [...body.children]) walk(child, page, page, style, over, stage ?? lifted, topLayer, page)
  return [...boxes, ...over.map(edges => placeOf(null, edges))]
}

// The boxes a press could land on in element and below it, but for skip and what it holds, those no box taken already
// holds. clip is where element is drawn at all, fixedClip where one placed fixed or absolute is, which escapes the
// overflow of what holds it
function walk(element: Element, clip: Edges, fixedClip: Edges, style: (element: Element) => Styled, out: Edges[], skip: Element | null, topLayer: (element: Element) => boolean, page: Edges): void {
  if (element === skip) return
  const styled = style(element)
  if (styled.display === 'none') return
  const lifted = topLayer(element)
  const own = lifted ? page : styled.position === 'fixed' || styled.position === 'absolute' ? fixedClip : clip
  const edges = edgesOf(element)
  const shown = within(edges, own)
  if (styled.pointerEvents !== 'none' && styled.visibility !== 'hidden' && !empty(shown) && !out.some(taken => inside(shown, taken))) out.push(shown)
  const contained = clipsAll(styled)
  const childClip = contained || (styled.overflowX !== 'visible' && styled.overflowY !== 'visible') ? within(own, edges) : own
  const childFixedClip = contained ? childClip : lifted ? page : fixedClip
  for (const child of [...element.children]) walk(child, childClip, childFixedClip, style, out, skip, topLayer, page)
}

// Calls changed whenever anything in body changes outside the layers the layout places, which tells main itself, and at a
// mark set on the page's root or on one of those layers, by which a style can change what every frame takes
export function watchOver(body: HTMLElement, placedByLayout: readonly Element[], changed: () => void): void {
  // Called from the observer's own callback, a microtask that runs before the next input task, so main hears of a box
  // before a press can land on it. The observer hands a batch of records at once, which merges them into one call
  const observer = new MutationObserver(records => {
    if (records.some(({ type, target }) => !placedByLayout.some(layer => (target === layer ? type !== 'attributes' : layer.contains(target))))) changed()
  })
  observer.observe(body, { subtree: true, childList: true, attributes: true, characterData: true })
  if (body.parentElement != null) observer.observe(body.parentElement, { attributes: true })
}
