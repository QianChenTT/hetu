// What waits for the human above the tabs: the stopped mode, the request first in line with its Confirm, what Install
// found and the note. Every string is drawn as text
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { classNames } from '../../api/policy-jobs.ts'
import type { Armed } from './arming.ts'
import { Button } from './button.tsx'
import { useHeight } from './height.ts'
import type { FoundRow, InstallBox } from './install.ts'
import { type Choice, choiceChange, type Part, requestKey, type Screen, type Shown, type TrustedPage } from './view.ts'
import { Word } from './word.tsx'

const WAIT_LINE = 'Ready in a moment, so a click meant for another window can’t approve this'
const FAILED_LINE = 'hetu couldn’t draw this window, so nothing can be confirmed in it. Restart hetu or quit'

// Where a human types or picks, which nothing new takes focus from
const typing = (active: Element | null) =>
  (active instanceof HTMLInputElement && active.type !== 'checkbox') || active instanceof HTMLSelectElement

// The heading of something new takes focus as it is drawn, never its Confirm. still keeps the window from scrolling to
// it, for what a plugin picks the time of
function Heading({ id, still, children }: { id?: string, still?: boolean, children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (!typing(document.activeElement)) heading.current?.focus({ preventScroll: still })
  }, [still])
  return <h1 ref={heading} id={id} tabIndex={-1}>{children}</h1>
}

const choiceLabels: Readonly<Record<Choice, string>> = { retry: 'Try again', 'switch-off': 'Start with it switched off', quit: 'Quit' }

type StoppedProps = { stopped: NonNullable<Screen['stopped']>, page: TrustedPage, grey: boolean }
function Stopped({ stopped, page, grey }: StoppedProps) {
  const choose = (choice: Choice) => {
    const change = choiceChange(stopped.control, choice)
    if (change !== null) page.ask(change)
    else if (choice === 'retry') page.relaunch()
    else page.quit()
  }
  return (
    <section className="stopped" tabIndex={-1}>
      {stopped.lines.map((line, at) => <p key={at}>{line}</p>)}
      {stopped.choices.map(choice => <Button key={choice} grey={grey} act={() => choose(choice)}>{choiceLabels[choice]}</Button>)}
    </section>
  )
}

const partOf = (part: Part, at: number) => (part.label ? <span key={at} className="label">{part.text}</span> : part.text)

// What decides: a request's Confirm and Cancel, or Install, Cancel and how many are ticked. It stays at the bottom of the
// window while what it decides on runs past it. What takes focus is scrolled clear of it, so the page holds its height,
// which wraps with the window
function Bar({ className, children }: { className: 'decide' | 'install-bar', children: ReactNode }) {
  return <div ref={useHeight<HTMLDivElement>(`--${className}`)} className={className}>{children}</div>
}

// Keyed by the request and what is drawn of it, so the next one, or the same one changed, is new nodes with nothing typed and a press under way on the last lands on
// nothing. armed is whether its own delay passed and confirms whether its Confirm is past every delay of something new.
// Until then its Confirm is disabled outright
type RequestProps = { request: NonNullable<Screen['request']>, behind: number, page: TrustedPage, grey: boolean, armed: boolean, confirms: boolean }
function Request({ request, behind, page, grey, armed, confirms }: RequestProps) {
  const [typed, setTyped] = useState('')
  const { id, type, revoke } = request
  const held = grey || !armed
  return (
    <section className="request">
      <Heading still>{request.heading.map(partOf)}</Heading>
      <ul>{request.notes.map((line, at) => <li key={at}>{line}</li>)}</ul>
      {type !== null && (
        <label>
          {`Type ${type} to confirm `}
          <span className="field">
            <input autoComplete="off" spellCheck={false} aria-disabled={held || undefined} value={typed} onChange={event => setTyped(event.target.value)} />
          </span>
        </label>
      )}
      <Bar className="decide">
        <Button disabled={!confirms} grey={grey || (type !== null && typed !== type)} act={() => page.confirm(id, type === null ? undefined : typed)}>Confirm</Button>
        <Button grey={held} act={() => page.cancel(id)}>Cancel</Button>
        {/* A revoke narrows, so it applies at once: the ask goes and the label never asks again */}
        {revoke !== null && <Button grey={held} act={() => page.ask(revoke)}>Cancel and revoke</Button>}
      </Bar>
      {behind > 0 && <p>{`${behind} more waiting`}</p>}
    </section>
  )
}

// The word of a line that says its state, one of the line's own. A line with none of these has no hue
const STATE_WORD = new RegExp(`^(?:Unsigned|Refused)\\b|\\b(?:unknown|${classNames.join('|')})\\b`)
function Stated({ line }: { line: string }) {
  const word = STATE_WORD.exec(line)
  if (word === null) return line
  return <>{line.slice(0, word.index)}<Word hue={word[0] === 'Refused' ? 'deny' : 'warn'}>{word[0]}</Word>{line.slice(word.index + word[0].length)}</>
}

// A note the core has no words for starts with the word itself. Keyed by the note, so a screen reader hears the word
// again with the next one
function RefusedNote({ note }: { note: string }) {
  return note.startsWith('Refused') ? <Stated line={note} /> : <><Word hue="deny">REFUSED</Word>{` ${note}`}</>
}

function Lines({ lines, label, className }: { lines: string[], label: string, className?: string }) {
  return <ul className={className} aria-label={label}>{lines.map((line, at) => <li key={at}>{line}</li>)}</ul>
}

type FoundProps = { row: FoundRow, busy: boolean, page: TrustedPage, grey: boolean }
function Found({ row, busy, page, grey }: FoundProps) {
  return (
    <fieldset>
      <legend>
        <label>
          <input
            type="checkbox" data-key={`tick:${row.id}`} checked={row.picked} disabled={row.problem !== null}
            aria-disabled={grey || busy || undefined} onChange={event => page.installer.tick(row.id, event.target.checked)}
          />
          {` ${row.label}`}
        </label>
      </legend>
      <p className={row.high ? 'high' : undefined}>{row.high ? <Stated line={row.line} /> : row.line}</p>
      <Lines lines={row.grants} label={`What ${row.id} may do`} />
      {row.lines.length > 0 && <Lines lines={row.lines} label={`Why ${row.id} has its class`} className="why" />}
      {row.problem !== null && <p className="note"><Word hue="deny">REFUSED</Word>{` ${row.problem}`}</p>}
    </fieldset>
  )
}

// A release's zips to pick from, or the plugins found with a box to tick each and its grants as sentences, then
// Install, which waits the delay like a Confirm since its request can apply at once. Every plugin found left out leaves
// Cancel alone. Keyed by the staging
type InstallingProps = { box: InstallBox, page: TrustedPage, grey: boolean, armed: boolean, confirms: boolean }
function Installing({ box, page, grey, armed, confirms }: InstallingProps) {
  const held = grey || !armed
  const nothing = box.step === 'found' && box.plugins.length === 0
  const cancel = <Button grey={held} act={() => page.installer.cancel()}>Cancel</Button>
  return (
    <section className="request installing" aria-labelledby="installing-heading">
      <Heading id="installing-heading">{box.step === 'assets' ? box.heading : nothing ? 'Nothing to install' : 'Install these plugins'}</Heading>
      {box.step === 'found' && <p>{box.source}</p>}
      {box.step === 'found' && !nothing && <p className="unsigned"><Stated line={box.unsigned} /></p>}
      {box.step === 'found' && box.leftOut !== null && <p>{box.leftOut}</p>}
      {box.step === 'assets' && box.assets.map((asset, place) => <Button key={place} grey={held} act={() => page.installer.asset(place)}>{asset.line}</Button>)}
      {box.step === 'found' && !nothing && (
        <>
          {box.plugins.map(row => <Found key={row.id} row={row} busy={box.busy} page={page} grey={held} />)}
          <p>Install asks for your Confirm on each plugin ticked with what it may do. The Confirm copies them into the plugin folder and approves them</p>
          <Bar className="install-bar">
            <p className="ticked">{box.count}</p>
            {/* The staging drawn goes with the click, so a newer one never installs from a click on this one */}
            <Button disabled={!confirms} grey={grey || !box.ready || box.busy} act={() => page.installer.install(box.staged)}>Install</Button>
            {cancel}
          </Bar>
        </>
      )}
      {(box.step === 'assets' || nothing) && cancel}
    </section>
  )
}

const boxKey = (box: InstallBox) => (box.step === 'found' ? `found:${box.staged}` : `assets:${box.heading}`)

// What waits, drawn from what is shown and what is armed alone
export function Waiting({ shown, armed, page }: { shown: Shown, armed: Armed, page: TrustedPage }) {
  const { screen, note, refused } = shown
  const { stopped, request, installing } = screen
  const grey = armed.focus
  const key = request === null ? null : requestKey(request)
  const asked = key === null || armed.request === key
  const staged = installing?.step !== 'found' || armed.staging === installing.staged
  // Read here too and not from the delay alone, which starts after the draw that shows something new
  const confirms = armed.confirms && asked && staged
  const holding = grey || (!confirms && (request !== null || installing?.step === 'found'))
  return (
    <>
      {/* Keeps its place once past, so no control moves as it goes live */}
      <p className={holding ? 'wait' : 'wait past'}>{WAIT_LINE}</p>
      {stopped !== null && <Stopped stopped={stopped} page={page} grey={grey} />}
      {request !== null && <Request key={key} request={request} behind={screen.behind} page={page} grey={grey} armed={asked} confirms={confirms} />}
      {installing !== null && (
        <Installing key={boxKey(installing)} box={installing} page={page} grey={grey} armed={staged} confirms={confirms} />
      )}
      {/* There while empty too, so a screen reader hears it change. It is the one place its words are in */}
      <p className="note" aria-live="polite">{refused && note !== null ? <RefusedNote key={note} note={note} /> : note}</p>
    </>
  )
}

// What is left of the window when drawing it threw: the way out and no Confirm. It takes the focus of what went
export function Failed({ page, grey }: { page: TrustedPage, grey: boolean }) {
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => section.current?.focus(), [])
  return (
    <section ref={section} className="stopped" tabIndex={-1}>
      <p>{FAILED_LINE}</p>
      <Button grey={grey} act={() => page.relaunch()}>Restart hetu</Button>
      <Button grey={grey} act={() => page.quit()}>Quit</Button>
    </section>
  )
}
