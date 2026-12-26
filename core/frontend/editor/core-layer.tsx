// The editor window's core layer above the stage: the banner, the notices, the bar and the note bar, drawn from the
// page's store as text. The editors and the frames are no part of it, so nothing drawn here takes one along. A control's
// key is what it stands for and a press under way on it lands through a redraw that changes nothing of that, else on
// nothing
import { Component, createRef, type MouseEvent, type ReactNode, type RefObject, useSyncExternalStore } from 'react'
import { Boundary } from '../lib/boundary.tsx'
import { WindowControls, type WindowState } from '../lib/window-bar.tsx'
import { Layers } from '../ui/layer.tsx'
import type { OpenLayers } from '../ui/open-layers.ts'
import { type MenuActs, ViewsMenu } from './menu.tsx'
import { noteActionLabels, type NoteAction, noteBar } from './note-bar.ts'
import type { NoteNotice } from './note-types.ts'
import { RealText } from './real-text.tsx'
import type { BannerLine, Notice, Shell } from './shell.ts'
import { type EditorState, type EditorStore, noticeOf, titleText } from './store.ts'

type ShellActs = Pick<Shell, 'open' | 'hideUnsigned'>
type Act = (instance: string, action: NoteAction) => void
// toNote moves focus to the note the bar is about
type NoteBarActs = { act: Act, toNote: () => void }
// What the row says of a tab that closed, and its way back
type ClosedTab = { closed?: EditorState['closed'], reopen?: () => void }
// The title's element, the bar's words once it failed
type Title = RefObject<HTMLElement | null>
// openLayers is the window's one, which holds what is open to its rules. pickRaw is the human's pick of what Real text
// shows
type LayerActs = { openLayers: OpenLayers, menu: MenuActs, pickRaw: (path: string | null) => void }
// The Views button
type ViewsButton = RefObject<HTMLButtonElement | null>
type CoreLayerProps = NoteBarActs & Pick<ClosedTab, 'reopen'> & { store: EditorStore, shell: ShellActs, title: Title, views: ViewsButton, layers: LayerActs, windowState: WindowState }

// A press of the mouse leaves focus where it is
function keepFocus(event: MouseEvent): void {
  if (document.activeElement !== document.body) event.preventDefault()
}

type HideProps = { shell: ShellActs, hide: NonNullable<BannerLine['hide']> }
export function HideControl({ shell, hide }: HideProps) {
  const press = ({ nativeEvent }: MouseEvent) => {
    if (nativeEvent.isTrusted) shell.hideUnsigned(hide.count)
  }
  return <button type="button" aria-label={hide.name} onClick={press} onMouseDown={keepFocus}>Hide</button>
}

// A part that hears what had focus in its box as it was drawn again
abstract class FocusHeld<Props, Box extends HTMLElement> extends Component<Props> {
  protected readonly box = createRef<Box>()

  // What has focus in the box as it is about to be drawn again
  override getSnapshotBeforeUpdate(): Element | null {
    const focused = document.activeElement
    return this.box.current?.contains(focused) ? focused : null
  }
}

// Focus in the banner stays on its control. When that went it goes to the hide control now there, else to the banner or,
// with no line left, to the title above it. Neither takes a press, so a held Enter presses nothing more
export class Banner extends FocusHeld<{ shell: ShellActs, lines: readonly BannerLine[], title: Title }, HTMLUListElement> {
  override componentDidUpdate(_props: unknown, _state: unknown, held: Element | null): void {
    const list = this.box.current
    if (held === null || list === null) return
    if (list.hidden) this.props.title.current?.focus()
    else if (!list.contains(held)) (list.querySelector('button') ?? list).focus()
  }

  override render() {
    const { shell, lines } = this.props
    return (
      <ul ref={this.box} id="banner" tabIndex={-1} hidden={lines.length === 0}>
        {lines.map(({ text, hide }) => <li key={text} className="line read">{text}{hide !== null && <HideControl shell={shell} hide={hide} />}</li>)}
      </ul>
    )
  }
}

// Each opens the trusted window at its request
export function Notices({ shell, notices }: { shell: ShellActs, notices: readonly Notice[] }) {
  return (
    <div id="notices" className="line" hidden={notices.length === 0}>
      {notices.map(({ id, text }) => <button key={id} type="button" onClick={() => shell.open(id)}>{text}</button>)}
    </div>
  )
}

// Focus on a button that went, with the bar or alone, goes to the note. A tab that closed has the row before the notice of
// the note now in front, whose own comes back after
export class NoteBar extends FocusHeld<NoteBarActs & ClosedTab & { notice: NoteNotice | null }, HTMLDivElement> {
  override componentDidUpdate(_props: unknown, _state: unknown, held: Element | null): void {
    if (held !== null && this.box.current?.contains(held) === false) this.props.toNote()
  }

  override render() {
    const { notice, act, closed = null, reopen } = this.props
    if (closed !== null) {
      return (
        <div ref={this.box} id="note-bar" className="line" data-hetu="note-bar">
          <span key="closed" id="note-actions" className="actions"><button key={`reopen ${closed.path}`} type="button" onClick={({ nativeEvent }) => nativeEvent.isTrusted && reopen?.()}>Reopen</button></span>
          <span id="note-text"><bdi>{closed.name}</bdi> closed, its text is a draft</span>
        </div>
      )
    }
    const { text, actions } = notice === null ? { text: '', actions: [] } : noteBar(notice)
    return (
      <div ref={this.box} id="note-bar" className="line" data-hetu="note-bar" hidden={notice === null}>
        <span id="note-text">{text}</span>
        <span id="note-actions" className="actions">
          {notice !== null && actions.map(action => (
            <button key={`${notice.instance} ${action} ${text}`} type="button" onClick={() => act(notice.instance, action)}>{noteActionLabels[action]}</button>
          ))}
        </span>
      </div>
    )
  }
}

// Opens another window, which asks more of the person, so its word ends in an ellipsis
const securityButton = (shell: ShellActs) => <button type="button" id="security" onClick={() => shell.open()}><span>Plugins and security…</span></button>

// The window's own bar, its top row in place of the system's title bar: the app's buttons at the left end, the title and
// the part the window is dragged by after them and the window's own minimize, maximize and close at the right end, so a
// slip from one group never lands on the other
type BarProps = { state: EditorState, store: EditorStore, shell: ShellActs, title: Title, views: ViewsButton, windowState: WindowState }
export function Bar({ state, store, shell, title, views, windowState }: BarProps) {
  return (
    <header id="bar">
      <span id="app-controls">
        <button type="button" id="raw-open" aria-pressed={state.layer === 'raw'} onClick={() => store.toggle('raw')}><span>Real text</span></button>
        <button ref={views} type="button" id="views" aria-haspopup="dialog" aria-expanded={state.layer === 'menu'} aria-controls="menu" onClick={() => store.toggle('menu')}><span>Views and look</span></button>
        {securityButton(shell)}
      </span>
      <span ref={title} id="title" data-hetu="note-title" tabIndex={-1}>{titleText(state)}</span>
      <WindowControls state={windowState} />
    </header>
  )
}

// What stands in each part's place once it failed, drawn with nothing the part draws with, so what threw can't throw again
const AFTER = 'Your notes still work below. Save them, then quit and start hetu again'
// windowState is there for the bar, whose window buttons stay when it failed, so the window can still be closed
type FailedProps = { words: RefObject<HTMLElement | null>, shell: ShellActs, windowState?: WindowState }
const alert = (id: string, words: FailedProps['words'], text: string) => <span ref={words} id={id} className="pad" role="alert" tabIndex={-1}>{text}</span>
export const failedParts = {
  banner: ({ words }: FailedProps) => <div id="banner">{alert('banner-failed', words, `hetu couldn’t draw its warnings here. ${AFTER}`)}</div>,
  notices: ({ words }: FailedProps) => <div id="notices">{alert('notices-failed', words, 'hetu couldn’t draw the requests that wait here. Plugins and security shows them')}</div>,
  bar: ({ words, shell, windowState }: FailedProps) => (
    <header id="bar">
      {alert('core-failed', words, `hetu couldn’t draw this bar, so its title and buttons are missing. ${AFTER}`)}
      {securityButton(shell)}
      {windowState !== undefined && <WindowControls state={windowState} />}
    </header>
  ),
  noteBar: ({ words }: FailedProps) => <div id="note-bar" data-hetu="note-bar">{alert('note-bar-failed', words, `hetu couldn’t draw what it says of this note, so its buttons are missing. ${AFTER}`)}</div>,
  menu: ({ words }: FailedProps) => alert('menu-failed', words, `hetu couldn’t draw the Views menu. ${AFTER}`),
  realText: ({ words }: FailedProps) => alert('real-text-failed', words, `hetu couldn’t draw Real text. ${AFTER}`),
  pageLayers: ({ words }: FailedProps) => alert('page-layers-failed', words, `hetu couldn’t draw the Views menu and Real text. ${AFTER}`),
}

const Drawn = ({ draw }: { draw: () => ReactNode }) => draw()

// A part whose draw throws leaves its words, the other parts, the notes and the frames as they were. Focus goes to the
// words when it was on what went. words is their ref when someone else holds it too
type PartProps = { name: keyof typeof failedParts, shell: ShellActs, draw: () => ReactNode, words?: RefObject<HTMLElement | null>, windowState?: WindowState }
export class Part extends Boundary<PartProps> {
  private readonly words = this.props.words ?? createRef<HTMLElement>()

  // What has focus as the part is about to be drawn again
  override getSnapshotBeforeUpdate(): Element | null {
    return document.activeElement
  }

  override componentDidUpdate(_props: unknown, before: { failed: boolean }, held: Element | null): void {
    if (this.state.failed && !before.failed && held?.isConnected === false) this.words.current?.focus()
  }

  protected override drawn() {
    return <Drawn draw={this.props.draw} />
  }

  protected override fallback() {
    const Failed = failedParts[this.props.name]
    return <Failed words={this.words} shell={this.props.shell} windowState={this.props.windowState} />
  }
}

// The Views menu and Real text, each drawn in the element of the layers and nowhere else in the page
export function PageLayers({ state, store, shell, views, layers }: Pick<CoreLayerProps, 'store' | 'shell' | 'views' | 'layers'> & { state: EditorState }) {
  return (
    <>
      <Part name="menu" shell={shell} draw={() => <ViewsMenu data={state.menu} acts={layers.menu} open={state.layer === 'menu'} onClose={() => store.closeLayer('menu')} button={views} />} />
      <Part name="realText" shell={shell} draw={() => <RealText view={state.raw} pick={layers.pickRaw} open={state.layer === 'raw'} onClose={() => store.closeLayer('raw')} />} />
    </>
  )
}

export function CoreLayerBody({ state, store, shell, title, views, act, toNote, layers, windowState, reopen }: CoreLayerProps & { state: EditorState }) {
  const pageLayers = <Part name="pageLayers" shell={shell} draw={() => <PageLayers state={state} store={store} shell={shell} views={views} layers={layers} />} />
  return (
    <Layers layers={layers.openLayers} id="page-layers" within={pageLayers}>
      {/* The window's top row, in the system's title bar's place */}
      <Part name="bar" shell={shell} words={title} windowState={windowState} draw={() => <Bar state={state} store={store} shell={shell} title={title} views={views} windowState={windowState} />} />
      <Part name="banner" shell={shell} draw={() => <Banner shell={shell} lines={state.banner.lines} title={title} />} />
      <Part name="notices" shell={shell} draw={() => <Notices shell={shell} notices={state.banner.notices} />} />
      <Part name="noteBar" shell={shell} draw={() => <NoteBar notice={noticeOf(state)} closed={state.closed} reopen={reopen} act={act} toNote={toNote} />} />
    </Layers>
  )
}

export function CoreLayer(props: CoreLayerProps) {
  const state = useSyncExternalStore(props.store.subscribe, props.store.snapshot)
  return <CoreLayerBody {...props} state={state} />
}
