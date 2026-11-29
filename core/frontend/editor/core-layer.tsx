// The editor window's core layer above the stage: the banner, the notices, the bar and the note bar, drawn from the
// page's store as text. The editors and the frames are no part of it, so nothing drawn here takes one along. A control's
// key is what it stands for and a press under way on it lands through a redraw that changes nothing of that, else on
// nothing
import { Component, createRef, type MouseEvent, useSyncExternalStore } from 'react'
import { noteActionLabels, type NoteAction, noteBar } from './note-bar.ts'
import type { NoteNotice } from './notes.ts'
import type { BannerLine, Notice, Shell } from './shell.ts'
import { type EditorState, type EditorStore, noticeOf, titleText } from './store.ts'

type ShellActs = Pick<Shell, 'open' | 'hideUnsigned'>
type Act = (instance: string, action: NoteAction) => void
// toNote moves focus to the note the bar is about
type NoteBarActs = { act: Act, toNote: () => void }
type CoreLayerProps = NoteBarActs & { store: EditorStore, shell: ShellActs }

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

// Focus in the banner stays on its control. When that went it goes to the hide control now there, else to the banner or,
// with no line left, to the title under it. Neither takes a press, so a held Enter presses nothing more
export class Banner extends Component<{ shell: ShellActs, lines: readonly BannerLine[] }> {
  private readonly list = createRef<HTMLUListElement>()

  // What has focus in the banner as it is about to be drawn again
  override getSnapshotBeforeUpdate(): Element | null {
    const focused = document.activeElement
    return this.list.current?.contains(focused) ? focused : null
  }

  override componentDidUpdate(_props: unknown, _state: unknown, held: Element | null): void {
    const list = this.list.current
    if (held === null || list === null) return
    if (list.hidden) document.getElementById('title')?.focus()
    else if (!list.contains(held)) (list.querySelector('button') ?? list).focus()
  }

  override render() {
    const { shell, lines } = this.props
    return (
      <ul ref={this.list} id="banner" tabIndex={-1} hidden={lines.length === 0}>
        {lines.map(({ text, hide }) => <li key={text}>{text}{hide !== null && <HideControl shell={shell} hide={hide} />}</li>)}
      </ul>
    )
  }
}

// Each opens the trusted window at its request
export function Notices({ shell, notices }: { shell: ShellActs, notices: readonly Notice[] }) {
  return (
    <div id="notices" hidden={notices.length === 0}>
      {notices.map(({ id, text }) => <button key={id} type="button" onClick={() => shell.open(id)}>{text}</button>)}
    </div>
  )
}

// Focus on a button that went, with the bar or alone, goes to the note
export class NoteBar extends Component<NoteBarActs & { notice: NoteNotice | null }> {
  private readonly bar = createRef<HTMLDivElement>()

  // What has focus in the bar as it is about to be drawn again
  override getSnapshotBeforeUpdate(): Element | null {
    const focused = document.activeElement
    return this.bar.current?.contains(focused) ? focused : null
  }

  override componentDidUpdate(_props: unknown, _state: unknown, held: Element | null): void {
    if (held !== null && this.bar.current?.contains(held) === false) this.props.toNote()
  }

  override render() {
    const { notice, act } = this.props
    const { text, actions } = notice === null ? { text: '', actions: [] } : noteBar(notice)
    return (
      <div ref={this.bar} id="note-bar" data-hetu="note-bar" hidden={notice === null}>
        <span id="note-text">{text}</span>
        <span id="note-actions">
          {notice !== null && actions.map(action => (
            <button key={`${notice.instance} ${action} ${text}`} type="button" onClick={() => act(notice.instance, action)}>{noteActionLabels[action]}</button>
          ))}
        </span>
      </div>
    )
  }
}

export function CoreLayerBody({ state, store, shell, act, toNote }: CoreLayerProps & { state: EditorState }) {
  return (
    <>
      <Banner shell={shell} lines={state.banner.lines} />
      <Notices shell={shell} notices={state.banner.notices} />
      <header id="bar">
        <span id="title" data-hetu="note-title" tabIndex={-1}>{titleText(state)}</span>
        <button type="button" id="raw-open" onClick={() => store.toggle('raw')}>Real text</button>
        <button type="button" id="views" onClick={() => store.toggle('menu')}>Views</button>
        <button type="button" id="security" onClick={() => shell.open()}>Plugins and security</button>
      </header>
      <NoteBar notice={noticeOf(state)} act={act} toNote={toNote} />
    </>
  )
}

function Drawn(props: CoreLayerProps) {
  const state = useSyncExternalStore(props.store.subscribe, props.store.snapshot)
  return <CoreLayerBody {...props} state={state} />
}

const FAILED_LINE = 'hetu couldn’t draw this bar, so its warnings and buttons are missing. Your notes still work below. Save them, then quit and start hetu again'

// Drawn with nothing the layer draws with, so what threw can't throw again
export function Failed({ shell }: { shell: ShellActs }) {
  return (
    <header id="bar">
      <span id="core-failed" role="alert" tabIndex={-1}>{FAILED_LINE}</span>
      <button type="button" id="security" onClick={() => shell.open()}>Plugins and security</button>
    </header>
  )
}

// A draw that throws leaves words and the way to the trusted window, the notes and frames under it as they were. Focus
// goes to the words when it was on what went
export class CoreLayer extends Component<CoreLayerProps, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })

  // Whether focus is in the layer as it is about to go. It is drawn again here only as it failed
  override getSnapshotBeforeUpdate(): boolean {
    return document.getElementById('core-layer')?.contains(document.activeElement) === true
  }

  override componentDidUpdate(_props: unknown, _state: unknown, held: boolean): void {
    if (held) document.getElementById('core-failed')?.focus()
  }

  override render() {
    return this.state.failed ? <Failed shell={this.props.shell} /> : <Drawn {...this.props} />
  }
}
