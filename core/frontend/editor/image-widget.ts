import { type EditorState, type Extension, Facet, StateEffect, StateField, type Text } from '@codemirror/state'
import { Decoration, type DecorationSet, EditorView, WidgetType } from '@codemirror/view'
import type { MarkedImage } from './image.ts'
import { plainClicks } from './plain-clicks.ts'

// The picture hetu draws over a picture's Markdown. It is the Markdown as text until the picture has loaded, so one that
// is refused, missing or no picture stays text. A plugin says only where, and no event tells it what was drawn

// The tallest a picture is drawn, in px. It is never wider than the note
export const MAX_IMAGE_HEIGHT = 480

// A URL main minted for one load of the file for a plugin whose read reaches it, null when it minted none
export type ImageUrl = (plugin: string, path: string) => Promise<string | null>
const imageUrl = Facet.define<ImageUrl, ImageUrl>({ combine: given => given[0] ?? (() => Promise.resolve(null)) })

// The path of the note an editor holds, which its pictures' addresses start from
export const noteMoved = StateEffect.define<string>()
const notePath = StateField.define<string>({
  create: () => '',
  update: (path, tr) => tr.effects.reduce((at, effect) => (effect.is(noteMoved) ? effect.value : at), path),
})
export const notePathOf = (state: EditorState): string => state.field(notePath, false) ?? ''

// How tall each picture was last drawn, by its path and the plugins it was asked for, so the text keeps its place while it
// loads again after a scroll. Only the last ones are kept
const heights = new Map<string, number>()
const MAX_HEIGHTS = 1000
function keepHeight(key: string, height: number): void {
  heights.delete(key)
  heights.set(key, height)
  if (heights.size > MAX_HEIGHTS) heights.delete(heights.keys().next().value as string)
}

// Ends the load of a widget's element once the element goes
const loads = new WeakMap<HTMLElement, AbortController>()

// Has CodeMirror read the lines' heights again. It does so by itself only when the whole content's height changed, which a
// picture in a note shorter than its pane leaves as it is, and a click would then find another line. The flag is
// CodeMirror's own and in no type of its, so the e2e test that clicks below a picture watches it
function measureLines(view: EditorView): void {
  (view as unknown as { viewState: { mustMeasureContent: boolean | 'refresh' } }).viewState.mustMeasureContent ||= true
  view.requestMeasure()
}

class ImageWidget extends WidgetType {
  readonly image: MarkedImage
  readonly text: string
  private readonly key: string

  constructor(image: MarkedImage, text: string) {
    super()
    this.image = image
    this.text = text
    this.key = JSON.stringify([image.path, ...image.owners])
  }

  // Where it is doesn't count, so an element moves with its text. Whose read shows it does: with a plugin gone it is asked
  // for again
  eq(other: ImageWidget): boolean {
    return other.key === this.key && other.text === this.text
  }

  get estimatedHeight(): number {
    return heights.get(this.key) ?? -1
  }

  toDOM(view: EditorView): HTMLElement {
    const box = document.createElement('span')
    box.className = 'cm-hetu-image'
    box.textContent = this.text
    const height = heights.get(this.key)
    if (height !== undefined) {
      box.classList.add('cm-hetu-image-box')
      box.style.minHeight = `${height}px`
    }
    const load = new AbortController()
    loads.set(box, load)
    void this.load(box, view, load.signal)
    return box
  }

  destroy(box: HTMLElement): void {
    loads.get(box)?.abort()
  }

  // Its clicks reach the editor
  ignoreEvent(): boolean {
    return false
  }

  // Asks for each plugin in turn until one's read shows the picture, each once
  private async load(box: HTMLElement, view: EditorView, signal: AbortSignal): Promise<void> {
    const ask = view.state.facet(imageUrl)
    for (const owner of this.image.owners) {
      const url = await ask(owner, this.image.path)
      if (signal.aborted) return
      const picture = url === null ? null : await loaded(url, signal)
      if (signal.aborted) return
      if (picture === null) continue
      picture.alt = this.image.alt
      box.replaceChildren(picture)
      box.classList.add('cm-hetu-image-box')
      box.style.minHeight = ''
      measureLines(view)
      view.requestMeasure({
        read: () => box.offsetHeight,
        // None while the note is not on screen
        write: height => {
          if (height > 0) keepHeight(this.key, height)
        },
      })
      return
    }
    heights.delete(this.key)
    box.classList.remove('cm-hetu-image-box')
    box.style.minHeight = ''
    measureLines(view)
  }
}

// The picture once it has loaded whole, null when it can't be
function loaded(url: string, signal: AbortSignal): Promise<HTMLImageElement | null> {
  return new Promise(resolve => {
    const picture = document.createElement('img')
    picture.draggable = false
    picture.addEventListener('load', () => resolve(picture))
    picture.addEventListener('error', () => resolve(null))
    signal.addEventListener('abort', () => {
      picture.removeAttribute('src')
      resolve(null)
    })
    picture.src = url
  })
}

export const drawImages = (images: readonly MarkedImage[], doc: Text): DecorationSet =>
  Decoration.set(images.map(image => Decoration.replace({ widget: new ImageWidget(image, doc.sliceString(image.from, image.to)) }).range(image.from, image.to)))

// The picture the event's target is, null for one still drawn as text, whose clicks are CodeMirror's
function imageUnder(view: EditorView, target: EventTarget | null, drawn: readonly MarkedImage[]): MarkedImage | null {
  const box = target instanceof HTMLImageElement ? target.closest('.cm-hetu-image') : null
  const start = box === null ? null : view.posAtDOM(box)
  return drawn.find(image => image.from === start) ?? null
}

// In fixed styles no plugin or theme reaches. The box is as wide as the picture, so the text beside it flows on
const looks = EditorView.baseTheme({
  '.cm-hetu-image-box': { display: 'inline-block', maxWidth: '100%', verticalAlign: 'bottom' },
  '.cm-hetu-image img': { display: 'block', maxWidth: '100%', maxHeight: `${MAX_IMAGE_HEIGHT}px`, cursor: 'text', userSelect: 'none' },
})

// What an editor needs to draw pictures: where its note is, how one is asked for and a plain click on one showing its
// Markdown, the caret at its words. drawn answers the pictures drawn
export function imageRules(path: string, ask: ImageUrl | undefined, drawn: (state: EditorState) => readonly MarkedImage[]): Extension {
  return [
    notePath.init(() => path),
    ask === undefined ? [] : imageUrl.of(ask),
    looks,
    // Read-only, a press goes on to CodeMirror, which puts the caret at an edge
    plainClicks((view, target) => (view.state.readOnly ? null : imageUnder(view, target, drawn(view.state))), (view, { from }) => {
      view.dispatch({ selection: { anchor: from + 2 }, scrollIntoView: true, userEvent: 'select.pointer' })
      view.focus()
    }),
  ]
}
