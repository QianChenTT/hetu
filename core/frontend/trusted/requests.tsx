// What waits for the human above the tabs: the stopped mode, the request first in line with its Confirm, what Install
// found and the note. Every string is drawn as text
import { type CSSProperties, Fragment, type ReactNode, useContext, useLayoutEffect, useRef, useState } from 'react'
import type { Armed } from './arming.ts'
import { Button } from './button.tsx'
import type { Heard } from './drawn.ts'
import { useHeight } from './height.ts'
import { classLine, grantLine, type GrantLine, plansOf, type Plan } from './confirm-lines.ts'
import { Commands } from './plugins.tsx'
import type { FoundRow, InstallBox } from './install.ts'
import { rowKeyOf } from './rows.ts'
import { DrawingContext, goToFirstRequest, useDrawing } from './drawing.tsx'
import { type Choice, choiceChange, confirmPlace, confirmRefusal, inRow, type Part, placedKey, type Said, type Screen, type Shown, STOPPED_PLACE, topNote, type TrustedPage, wordBefore } from './view.ts'
import { Word } from './word.tsx'
import { BUSY, cannotTell } from './words.ts'

// What the controls say while they take no press, in the foot of the window and never in the strip that names it
const FAILED_LINE = 'hetu couldn’t draw this window, so nothing can be confirmed in it'

// Where a human types or picks, which nothing new takes focus from
const typing = (active: Element | null) =>
  (active instanceof HTMLInputElement && active.type !== 'checkbox') || active instanceof HTMLSelectElement

// The heading of something new takes focus as it is drawn, never its Confirm. still keeps the window from scrolling to
// it, for what a plugin picks the time of
function Heading({ id, name, still, children }: { id?: string, name?: string, still?: boolean, children: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(() => {
    if (!typing(document.activeElement)) heading.current?.focus({ preventScroll: still })
  }, [still])
  return <h1 ref={heading} id={id} data-key={name} tabIndex={-1}>{children}</h1>
}

const choiceLabel = (choice: Choice, control: string): string =>
  (choice === 'retry' ? 'Try again' : choice === 'quit' ? 'Quit' : `Start without ${control === 'log' ? 'the log' : `the ${control}`}`)

// The failure by its word, what the control does, then each choice with what it does beside it. A choice's Confirm takes
// the place of the choices and its Cancel brings them back
type StoppedProps = { stopped: NonNullable<Screen['stopped']>, page: TrustedPage, grey: boolean }
function Stopped({ stopped, page, grey }: StoppedProps) {
  const { confirm = null, notes = [], waits = false } = useContext(DrawingContext) ?? {}
  const choose = (choice: Choice) => {
    const change = choiceChange(stopped.control, choice)
    if (change !== null) page.ask(change, undefined, STOPPED_PLACE)
    else if (choice === 'retry') page.relaunch()
    else page.quit()
  }
  const asking = confirm?.slot === STOPPED_PLACE
  const [first, ...rest] = stopped.lines
  return (
    <section className="stopped" tabIndex={-1}>
      <p><Word hue="deny">FAILED</Word>{` ${first}`}</p>
      {rest.map((line, at) => <p key={at} className={at === 0 ? 'muted' : undefined}>{line}</p>)}
      {asking ? confirm.node : (
        <div className="choose-grid">
          {stopped.choices.map(choice => (
            <div key={choice} className="action choose">
              <Button grey={grey || (waits && choice === 'switch-off')} asks={choice === 'switch-off'} act={() => choose(choice)}>{choiceLabel(choice, stopped.control)}</Button>
              <span className="muted">{stopped.says?.[choice] ?? ''}</span>
            </div>
          ))}
        </div>
      )}
      {notes.filter(note => note.slot === STOPPED_PLACE).map(note => note.node)}
    </section>
  )
}

const partOf = (part: Part, at: number) => (part.label ? <span key={at} className="label">{part.text}</span> : part.text)

// What decides: a request's Cancel and Confirm, or how many are ticked, Cancel and Install, the safe answer first. It stays at the bottom of the
// window while what it decides on runs past it. What takes focus is scrolled clear of it, so the page holds its height,
// which wraps with the window. It is the last thing in its box: what can't be acted on stands before it, and the box's
// border is drawn under it, never over
function Bar({ className, children }: { className: 'decide' | 'install-bar', children: ReactNode }) {
  return <div ref={useHeight<HTMLDivElement>(`--${className}`)} className={className}>{children}</div>
}

// Keyed by the request and what is drawn of it, so the next one, or the same one changed, is new nodes with nothing typed and a press under way on the last lands on
// nothing. armed is whether its own delay passed and confirms whether its Confirm is past every delay of something new.
// Until then its Confirm is disabled outright. main is what main answered of its own count, which Confirm alone waits for too.
// silent is what the window says once main never answered. answer is the data-key of its answer in the list, where focus goes
// from it, as no press on an answer does anything
type RequestProps = {
  refusal?: ReactNode, answer?: string, request: NonNullable<Screen['request']>, heading?: Part[], behind: number, next: string | null, page: TrustedPage, grey: boolean, armed: boolean, confirms: boolean, main: Heard, silent: string
}
function Request({ refusal, answer, request, heading, behind, next, page, grey, armed, confirms, main, silent }: RequestProps) {
  const waits = useContext(DrawingContext)?.waits ?? false
  const [typed, setTyped] = useState('')
  const { id, type, revoke } = request
  const held = grey || !armed
  const section = useRef<HTMLElement>(null)
  // Read before the draw. A refusal comes in before the buttons, which end the box, so they would go down by its height.
  // Where they stood they stay: the window scrolls by what it took, as far as the page can
  const barTop = useRef<number | null>(null)
  if (typeof document !== 'undefined') barTop.current = section.current?.querySelector('.decide')?.getBoundingClientRect().top ?? null
  const refused = refusal !== undefined
  useLayoutEffect(() => {
    if (!refused || barTop.current === null) return
    const by = section.current!.querySelector('.decide')!.getBoundingClientRect().top - barTop.current
    if (by < 1) return
    window.scrollBy(0, by)
  }, [refused])
  return (
    <section ref={section} className="request">
      <Heading name={answer} still>{(heading ?? request.heading).map(partOf)}</Heading>
      <p className="muted asker">{request.asker}</p>
      <Notes lines={request.notes} />
      {behind > 0 && next !== null && <p className="muted next">{`Next: ${next}${behind > 1 ? `, and ${behind - 1} more waiting` : ''}`}</p>}
      {type !== null && (
        <label>
          <span>Type <span className="label">{JSON.stringify(type)}</span> to confirm</span>
          <span className="field">
            <input autoComplete="off" spellCheck={false} aria-label={`Type ${type} to confirm`} aria-disabled={held || undefined} value={typed} onChange={event => setTyped(event.target.value)} />
          </span>
        </label>
      )}
      {refusal}
      <Bar className="decide">
        <Button name={answer} grey={held} act={() => page.cancel(id)}>Cancel</Button>
        <Button name={answer} disabled={!confirms} grey={grey || !main.confirm || (type !== null && typed !== type)} act={() => page.confirm(id, type === null ? undefined : typed)}>Confirm</Button>
        {/* A revoke narrows, so it applies at once: the ask goes and the label never asks again */}
        {revoke !== null && <Button grey={held || waits} act={() => page.ask(revoke)}>Cancel and revoke</Button>}
        <WhyGrey says={main.says} silent={silent} />
      </Bar>
    </section>
  )
}

// Why Confirm stays grey, under the buttons in room that is always there, as tall as the longest of its lines at any width,
// so neither line moves Confirm or Cancel. The room is the stylesheet's, so nothing reads it out
function WhyGrey({ says, silent }: { says: Heard['says'], silent: string }) {
  return <p className="why-grey" data-room={silent} aria-live="polite"><span>{says === null ? '' : says === 'busy' ? BUSY : silent}</span></p>
}

// A line of the core's words about a Confirm. A line that is a class is plain, with High risk beside it where the class
// is one of higher risk. A grant that runs commands has each as a line. Where several lines start with "It asks to" the start
// is said once
const ASKS = 'It asks to '
function Notes({ lines }: { lines: string[] }) {
  const found = plansOf(lines)
  if (found !== null) {
    return (
      <>
        {found.before.length > 0 && <ul>{found.before.map((line, at) => <li key={at}><Stated line={line} /></li>)}</ul>}
        {found.plans.map((plan, at) => <PlanView key={at} plan={plan} />)}
      </>
    )
  }
  const asks = lines.filter(line => line.startsWith(ASKS)).length > 1
  const first = lines.findIndex(line => line.startsWith(ASKS))
  return (
    <ul>
      {lines.map((line, at) => {
        const cls = classLine(line)
        const text = asks && line.startsWith(ASKS) ? line.charAt(ASKS.length).toUpperCase() + line.slice(ASKS.length + 1) : line
        const grant: GrantLine = cls === null ? grantLine(text) : { text, commands: [] }
        return (
          <Fragment key={at}>
            {asks && at === first && <li className="lead muted">It asks to</li>}
            <li>
              {cls?.high === true && <><Word hue="warn">High risk</Word>{' '}</>}
              <Stated line={grant.text} />
              <Commands commands={grant.commands} />
            </li>
          </Fragment>
        )
      })}
    </ul>
  )
}

// A plugin to install as one thing, in the card and in the Confirm: its head, its class with High risk where it is one,
// each grant with commands as command lines, then why the class is what it is
type Planned = { class: string | null, high: boolean, grants: GrantLine[], why: string[], label: string }
function PlanBody({ class: classText, high, grants, why, label }: Planned) {
  return (
    <>
      {classText !== null && <p>{high && <><Word hue="warn">High risk</Word>{' '}</>}{classText}</p>}
      <ul aria-label={`What ${label} may do`}>
        {grants.map((grant, at) => <li key={at}>{grant.text}<Commands commands={grant.commands} /></li>)}
      </ul>
      {why.length > 0 && <Lines lines={why} label={`Why ${label} has its class`} className="why" />}
    </>
  )
}

function PlanView({ plan }: { plan: Plan }) {
  return (
    <div className="plan">
      <p className="plan-head">{plan.head}</p>
      <PlanBody class={plan.class?.class ?? null} high={plan.class?.high ?? false} grants={plan.grants} why={plan.why} label={plan.head} />
    </div>
  )
}

// The word of a line that says its state: Unsigned is a label hetu vouches for, drawn swapped, and Refused is in deny. A line
// with none of these has no hue. A class is never hued
const STATE_WORD = /^(?:Unsigned|Refused)\b/
function Stated({ line }: { line: string }) {
  const word = STATE_WORD.exec(line)
  if (word === null) return line
  const rest = line.slice(word[0].length)
  if (word[0] === 'Unsigned') return <><span className="badge">Unsigned</span>{rest.replace(/^:/, '')}</>
  return <><Word hue="deny">{word[0]}</Word>{rest}</>
}

// A note under its word in deny. One the core has no words for starts with the word itself. Keyed by the note, so a
// screen reader hears the word again with the next one
function DeniedNote({ note, denied }: { note: string, denied: Said['denied'] }) {
  const word = wordBefore({ note, denied })
  return word === null ? <Stated line={note} /> : <><Word hue="deny">{word}</Word>{` ${note}`}</>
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
      {row.problem === null
        ? <PlanBody class={row.line} high={row.high} grants={row.grants.map(grant => ({ text: grant.sentence, commands: grant.commands }))} why={row.lines} label={row.id} />
        : (
          <>
            <ul aria-label={`What ${row.id} may do`}>{row.grants.map((grant, at) => <li key={at}>{grant.sentence}<Commands commands={grant.commands} /></li>)}</ul>
            <p className="note"><Word hue="deny">REFUSED</Word>{` ${row.problem}`}</p>
          </>
        )}
    </fieldset>
  )
}

// A release's zips to pick from, or the plugins found with a box to tick each and its grants as sentences, then
// Install, which waits the delay like a Confirm since its request can apply at once. Every plugin found left out leaves
// Cancel alone. Keyed by the staging
type InstallingProps = { box: InstallBox, page: TrustedPage, grey: boolean, armed: boolean, confirms: boolean, main: Heard }
function Installing({ box, page, grey, armed, confirms, main }: InstallingProps) {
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
          <Bar className="install-bar">
            <p className="ticked">{box.count}</p>
            {/* The staging drawn goes with the click, so a newer one never installs from a click on this one */}
            {cancel}
            <Button disabled={!confirms} grey={grey || !main.input || !box.ready || box.busy} act={() => page.installer.install(box.staged)}>Install</Button>
          </Bar>
        </>
      )}
      {(box.step === 'assets' || nothing) && cancel}
    </section>
  )
}

export const boxKey = (box: InstallBox) => (box.step === 'found' ? `found:${box.staged}` : `assets:${box.heading}`)

// What of what waits is past its delay, from what is shown and what is armed. Read here too and not from the delay alone,
// which starts after the draw that shows something new
function pastDelay(shown: Shown, armed: Armed): { asked: boolean, staged: boolean, confirms: boolean } {
  const { installing } = shown.screen
  const key = placedKey(shown)
  const asked = key === null || armed.request === key
  const staged = installing?.step !== 'found' || armed.staging === installing.staged
  return { asked, staged, confirms: armed.confirms && asked && staged }
}

type WaitingProps = { shown: Shown, armed: Armed, page: TrustedPage }

// The request first in line as it stands in the list or above the tabs, a new one once it moved
export function FirstRequest({ shown, armed, page, refusal }: WaitingProps & { refusal?: ReactNode }) {
  const { request, behind, next } = shown.screen
  if (request === null) return null
  const { asked, confirms } = pastDelay(shown, armed)
  const place = confirmPlace(shown)
  // In the stopped mode its Confirm is headed with the words of the choice that raised it
  const { stopped } = shown.screen
  const heading = stopped !== null && request.kind === 'plugin.off' ? [{ text: `Start without the ${stopped.control}`, label: false }] : undefined
  return (
    <Request
      key={placedKey(shown)} refusal={refusal} answer={place === null ? undefined : answerAt(place)} request={request} heading={heading} behind={behind} next={next} page={page} grey={armed.focus} armed={asked} confirms={confirms}
      main={armed.main} silent={cannotTell(shown.screen.startup?.due === true)}
    />
  )
}

const answerAt = (place: string) => `${place} answer`

// A note with the word of a refusal, read aloud where it is drawn but at its place in the list, whose words the status
// line says
export function Noted({ note, denied, place }: Pick<Said, 'note' | 'denied'> & { place?: string }) {
  const listed = place === undefined ? { 'aria-live': 'polite' as const } : { tabIndex: -1, 'data-key': answerAt(place) }
  return <p className="note" {...listed}>{denied !== null && note !== null ? <DeniedNote key={note} note={note} denied={denied} /> : note}</p>
}

// A press in the list: asking while its answer is on its way, then what hetu turned down in a word apart from a row's
// own state and the press that asks again, never what went through, which the row shows itself
export function Answer({ said, page, grey }: { said: Said, page: TrustedPage, grey: boolean }) {
  const { place, note, again } = said
  const waits = useContext(DrawingContext)?.waits ?? false
  if (note === null && said.size === undefined) return <p className="note" tabIndex={-1} data-key={answerAt(place)} />
  if (note === null) {
    // Where the Confirm will stand, as large as it likely is, so it only grows down when it comes. Nothing in it presses
    const lines = { '--lines': said.size } as CSSProperties
    return (
      <section className="request asking" style={lines} tabIndex={-1} data-key={answerAt(place)} aria-busy="true">
        <h1>Asking hetu…</h1>
      </section>
    )
  }
  return (
    <p className="note" tabIndex={-1} data-key={answerAt(place)}>
      {said.denied !== null ? <DeniedNote note={note} denied={said.denied} /> : note}
      {again !== undefined && <>{' '}<Button name={`${place} again`} grey={grey || waits} act={() => page.ask(again, undefined, place)}>Ask again</Button></>}
      {said.denied !== null && <>{' '}<Button name={`${place} dismiss`} grey={grey} act={() => page.dismiss(place)}>Dismiss</Button></>}
    </p>
  )
}

// The request above the tabs. One the human goes to from its row in the list leaves its room here until it was
// answered, so the list doesn't move under the pointer while it waits. The room then closes and the window scrolls by it
// where it can, so the row stays where it is. A Confirm that goes to a place outside a list, the notes folder's for one,
// leaves no room and no line, since it is drawn where it was asked for
function Above({ shown, armed, page, refusal }: WaitingProps & { refusal?: ReactNode }) {
  const id = shown.screen.request?.id ?? null
  const place = confirmPlace(shown)
  const row = place !== null && inRow(shown, place)
  const box = useRef<HTMLDivElement>(null)
  const was = useRef<{ id: string, height: number } | null>(null)
  const [left, leave] = useState<string | null>(null)
  useLayoutEffect(() => {
    if (id !== null && place === null) {
      box.current!.style.minHeight = ''
      was.current = { id, height: box.current!.offsetHeight }
      leave(null)
    } else if (place !== null && row && was.current?.id === id) {
      box.current!.style.minHeight = `${was.current!.height}px`
      was.current = null
      leave(rowKeyOf(place))
    } else if (place !== null && !row) {
      box.current!.style.minHeight = ''
      was.current = null
      leave(null)
    }
  })
  useLayoutEffect(() => {
    if (left === null || place !== null) return
    box.current!.style.minHeight = ''
    leave(null)
  }, [left, place])
  return (
    <div ref={box} className="above">
      {place === null && <FirstRequest shown={shown} armed={armed} page={page} refusal={refusal} />}
      {left !== null && <p className="muted">{`${place === null ? 'Answered' : 'Its Confirm is'} in the list, in the row of ${left.slice(left.indexOf(':') + 1)}`}</p>}
    </div>
  )
}

// Whether the controls take no press for now: the delay since the window showed or gained focus, or the one of something new
export function holdingOf(shown: Shown | null, armed: Armed): boolean {
  if (shown === null) return armed.focus
  const { request, installing } = shown.screen
  const { confirms } = pastDelay(shown, armed)
  return armed.focus || (!confirms && (request !== null || installing?.step === 'found'))
}

// A request nobody raised from a row, named in one line while no part of its box is in view, which takes its room in the
// content and stays under the strip. Never over a box that is partly in view, and the page is never scrolled for it. It
// takes no focus: the request's heading has it, and a line that took it would leave it on the page when the box came into view
function LateLine({ text }: { text: string }) {
  const { grey } = useDrawing()
  const line = useHeight<HTMLParagraphElement>('--late')
  return (
    <p ref={line} className="late" tabIndex={-1} data-key="late" aria-live="polite">
      <Word hue="warn">WAITING</Word>
      {` ${text}`}
      <Button grey={grey} act={goToFirstRequest}>Show it</Button>
    </p>
  )
}

function Late({ shown }: { shown: Shown }) {
  const id = shown.screen.request?.id ?? null
  const place = confirmPlace(shown)
  const [seen, see] = useState(true)
  useLayoutEffect(() => {
    const box = document.querySelector('.above .request')
    if (id === null || place !== null || box === null || typeof IntersectionObserver === 'undefined') {
      see(true)
      return
    }
    // A strip scrolled away with the page, as one too tall for a small window is, covers nothing
    const header = Math.max(0, document.querySelector('header')?.getBoundingClientRect().bottom ?? 0)
    // Any part of the box in view is in view
    const watch = new IntersectionObserver(entries => see(entries.at(-1)!.isIntersecting), { rootMargin: `-${Math.ceil(header)}px 0px 0px 0px` })
    watch.observe(box)
    return () => watch.disconnect()
  }, [id, place])
  if (id === null || place !== null || seen) return null
  return <LateLine text={shown.screen.request!.text} />
}

export { Late }

// What waits, drawn from what is shown and what is armed alone
export function Waiting({ shown, armed, page }: WaitingProps) {
  const { stopped, request, installing } = shown.screen
  const grey = armed.focus
  const { staged, confirms } = pastDelay(shown, armed)
  const top = topNote(shown)
  // A refusal of a Confirm standing above the tabs is said in its box and with one way on
  const refusal = confirmRefusal(shown)
  const inBox = refusal !== null
  return (
    <>
      {stopped !== null && <Stopped stopped={stopped} page={page} grey={grey} />}
      <Above shown={shown} armed={armed} page={page} refusal={inBox ? <Noted note={refusal} denied="REFUSED" /> : undefined} />
      {installing !== null && (
        <Installing key={boxKey(installing)} box={installing} page={page} grey={grey} armed={staged} confirms={confirms} main={armed.main} />
      )}
      {/* There while empty too, so a screen reader hears it change. It is the one place its words are in */}
      <Noted note={inBox ? null : top.note} denied={inBox ? null : top.denied} />
    </>
  )
}

// What is left of the window when drawing it threw: the way out and no Confirm. It takes the focus of what went
export function Failed({ page, grey }: { page: TrustedPage, grey: boolean }) {
  const section = useRef<HTMLElement>(null)
  useLayoutEffect(() => section.current?.focus(), [])
  return (
    <section ref={section} className="stopped" tabIndex={-1}>
      <p><Word hue="deny">FAILED</Word>{` ${FAILED_LINE}`}</p>
      <Button grey={grey} act={() => page.relaunch()}>Restart hetu</Button>
      <Button grey={grey} act={() => page.quit()}>Quit</Button>
    </section>
  )
}
