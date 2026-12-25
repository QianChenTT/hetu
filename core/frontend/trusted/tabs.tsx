// The tabs on the left, the picked one's content and Restart and Quit after it. Every string is drawn as text
import { Fragment, type KeyboardEvent, type ReactNode } from 'react'
import type { Change } from '../../api/changes.ts'
import { Button } from './button.tsx'
import { Act, Field, InstallControls, labelOf, nameOf, SwitchRow, useDrawing } from './drawing.tsx'
import { useHeight } from './height.ts'
import { exampleFor } from './limit-words.ts'
import { isMac, Parts, Plugins, RowGroup, Slot } from './plugins.tsx'
import type { PluginAction } from './rows.ts'
import type { Startup } from './startup.ts'
import { FOLDER_PLACE, IDENTITY_PLACE, type IdentityRow, INSTALL_LINE, INSTALL_PLACE, type Limit, limitChange, type Screen, SWITCH_PLACE, type Tab } from './view.ts'
import { Word } from './word.tsx'

// The startup flow: where it stands, each step's name a button going to it, then one step with what it has done and the
// control it offers, and last one row of moves that has the same shape on every step: Back at the left, Next at the right,
// each greyed when it can't act, its reason under them. On the last step, once the flow ended, Next is Done and Go to
// Plugins stands beside it. While it is due the last step says what is left. An install stays a request here, so its
// Confirm is drawn above and waits out the delay
function Guide({ startup, folderSwitch }: { startup: Startup, folderSwitch: string[] }) {
  const { page, grey, notes, confirm } = useDrawing()
  const step = startup.steps[startup.at]!
  const lastStep = startup.at === startup.steps.length - 1
  const asking = confirm?.slot === FOLDER_PLACE
  const next = startup.held !== null || (lastStep && startup.due)
  return (
    <section className="startup" aria-label="Get started with hetu">
      <ol className="guide-steps" aria-label="Steps">
        {startup.steps.map(({ title, done }, at) => (
          <li key={at} className={done === null ? undefined : 'done-step'}>
            <Button name={`guide-step:${at}`} current={at === startup.at} grey={grey} act={() => page.guideTo(at)}>{done === null ? title : `${title} (done)`}</Button>
          </li>
        ))}
      </ol>
      <div key={startup.at} className="guide-step">
        {step.lines.map((line, at) => <p key={at}>{line}</p>)}
        {step.done !== null && <p className="done">{step.done}</p>}
        {step.offers === 'folder' && (asking ? <FolderConfirm /> : <Act asks act={() => page.pickFolder()}>Pick a folder</Act>)}
        {step.offers === 'folder' && <FolderSwitchLines lines={folderSwitch} />}
        {step.offers === 'install' && <InstallControls list="startup" words="or from a GitHub link, a suggestion to edit or replace" suggested={startup.suggested} mac={isMac() ? INSTALL_LINE : null} />}
        {step.offers === 'install' && notes.find(note => note.slot === INSTALL_PLACE)?.node}
      </div>
      <div className="guide-moves">
        <Act name="guide-back" held={startup.at === 0} act={() => page.guideTo(startup.at - 1)}>Back</Act>
        <span className="guide-end">
          {!startup.due && <Act act={() => page.leaveGuide()}>Go to Plugins</Act>}
          {lastStep && !startup.due
            ? <Act key="done" name="guide-next" act={() => page.leaveGuide()}>Done</Act>
            : <Act key="next" name="guide-next" why={next ? 'guide-held' : undefined} held={next} act={() => page.guideTo(startup.at + 1)}>Next</Act>}
        </span>
      </div>
      <p id="guide-held" className="muted guide-line">{startup.held ?? startup.left ?? ''}</p>
    </section>
  )
}

// The folder's Confirm and what answered it, in place of the button that raised it
function FolderConfirm() {
  const { confirm, notes } = useDrawing()
  return <>{confirm?.node}{notes.filter(note => note.slot === FOLDER_PLACE).map(note => note.node)}</>
}

// What picking another folder does, under the button that picks one. The Confirm that takes the button's place says it itself
function FolderSwitchLines({ lines }: { lines: string[] }) {
  const { confirm } = useDrawing()
  return confirm?.slot === FOLDER_PLACE ? null : lines.map((line, at) => <p key={at} className="muted">{line}</p>)
}

// The actions that take each other's place
const actionPlaces: Partial<Record<PluginAction, string>> = { 'switch-on': 'switch', 'switch-off': 'switch', stop: 'run', restart: 'run' }

// A setting that guards something by its name, a switch and its state as a word. Its Confirm opens under it, where it was
// pressed. loose is the state that weakens a check, drawn in warn
type SettingProps = { slot: string, label: string, on: boolean, loose: boolean, change: Change }
function Setting({ slot, label, on, loose, change }: SettingProps) {
  const { page } = useDrawing()
  const state = loose ? <Word hue="warn">{on ? 'ON' : 'OFF'}</Word> : on ? 'on' : 'off'
  return (
    <Slot slot={slot}>
      <SwitchRow name={slot} label={label} on={on} state={state} act={() => page.ask(change, undefined, slot)}>{label}</SwitchRow>
    </Slot>
  )
}

// What weakens hetu is folded, each still one click and its Confirm away. The summary says what failed, then what is
// off or loosened
function Advanced({ shown }: { shown: Screen }) {
  const { grey, kept } = useDrawing()
  const { failed, loosened } = shown.loosened
  const { verification, on, offered, unsigned } = shown.dev
  const picking = kept.drafts.devpick === '1'
  const skipped = verification.change !== null && 'on' in verification.change && !verification.change.on
  return (
    <details className="advanced" open={kept.advanced}>
      <summary
        aria-disabled={grey || undefined}
        onClick={event => {
          event.preventDefault()
          kept.fold(!kept.advanced)
        }}
      >
        Advanced
        {failed.length > 0 && <span className="failed">{' · '}<Word hue="deny">FAILED</Word>{` ${failed.join(' · ')}`}</span>}
        {loosened.length > 0 && <span className="loosened">{' · '}<Word hue="warn">LOOSENED</Word>{` ${loosened.join(' · ')}`}</span>}
      </summary>
      <RowGroup rows={shown.controls} title="Security controls" />
      <section className="plugins">
        <h3>Confirms and checks</h3>
        <Setting slot={`${SWITCH_PLACE}confirm`} label="Ask for a Confirm in this window" on={shown.protection.on} loose={!shown.protection.on} change={shown.protection.change} />
        <Setting slot={`${SWITCH_PLACE}verification`} label="Check plugin files" on={!skipped} loose={skipped} change={verification.change!} />
      </section>
      {/* Dev mode loosens what loads, so each plugin it is on for is a row of its own and the rest are offered on request */}
      <section className="plugins">
        <h3>Dev</h3>
        {on.map(row => <Setting key={row.line} slot={`${SWITCH_PLACE}dev ${row.name}`} label={row.line} on loose change={row.change!} />)}
        <p className="dev-pick">
          <Act asks={!picking} act={() => kept.keep('devpick', picking ? '' : '1')}>{picking ? 'Close the list' : 'Dev mode for a plugin'}</Act>
        </p>
        {picking && (offered.length === 0 ? <p className="muted">No other plugin loads</p> : offered.map(row => (
          <Setting key={row.line} slot={`${SWITCH_PLACE}dev ${row.name}`} label={row.line} on={false} loose={false} change={row.change!} />
        )))}
        <p className="muted">{`Unsigned builds trusted: ${unsigned}`}</p>
      </section>
    </details>
  )
}

function Switches({ shown }: { shown: Screen }) {
  return (
    <>
      <Parts shown={shown} />
      {shown.switches.length > 0 && (
        <section className="plugins">
          <h3>Any command</h3>
          {shown.switches.map((row, at) => <p key={at}>{row.line}</p>)}
        </section>
      )}
      <Advanced shown={shown} />
    </>
  )
}

// The folder is a trust boundary, so the tab says so, shows the path whole and says what a switch does
function NotesFolder({ shown }: { shown: Screen }) {
  const { page, confirm, notes } = useDrawing()
  const asking = confirm?.slot === FOLDER_PLACE
  const none = shown.luoshu === 'none picked'
  return (
    <section className="luoshu">
      <p>{none ? 'No folder is picked, so hetu has no notes to work on' : 'hetu works on the notes in this folder and reaches nothing outside it'}</p>
      {!none && <p><span className="label">{shown.luoshu}</span></p>}
      {asking ? <FolderConfirm /> : <p><Act asks act={() => page.pickFolder()}>{none ? 'Pick a folder' : 'Pick another folder'}</Act></p>}
      {!asking && notes.filter(note => note.slot === FOLDER_PLACE).map(note => note.node)}
      {shown.folderWaits && <p>A new folder waits for your Confirm</p>}
      <FolderSwitchLines lines={shown.folderSwitch} />
    </section>
  )
}

// A pair as a plugin's row is drawn: its field in quotes as the name, its state word, Revoke at the right, then what it
// connects through and each grant it holds on a line of its own. A field in quotes is drawn in a fixed-width face that
// wraps anywhere, so I and l read apart and its end stays in view however long it is
function Identity({ row, at }: { row: IdentityRow, at: number }) {
  const { page } = useDrawing()
  const slot = `${IDENTITY_PLACE}${at}`
  const { label, state, via, grants, change } = row
  const head = (
    <div className="entry-head">
      <span className="label name">{label}</span>
      <span className="word">{state}</span>
      <span className="do">{change !== null && <Act name={nameOf(change)} label={labelOf('Revoke', change)} act={() => page.ask(change, undefined, slot)}>Revoke</Act>}</span>
    </div>
  )
  return (
    <section className="entry" data-row={slot}>
      <Slot slot={slot} head={head} />
      <div className="entry-body">
        <p className="muted">{via}</p>
        {grants.length > 0 && <ul aria-label={`What ${label} may do`}>{grants.map((grant, place) => <li key={place}>{grant}</li>)}</ul>}
      </div>
    </section>
  )
}

function Identities({ shown }: { shown: Screen }) {
  const { rows, about, empty } = shown.identities
  return (
    <section className="plugins identities">
      {rows.length === 0 && <p className="muted">{empty}</p>}
      {rows.map((row, at) => <Identity key={row.label} row={row} at={at} />)}
      {rows.length > 0 && <p className="muted">{about}</p>}
    </section>
  )
}

// The unit a value is shown in, as its text ends: 4 MB is MB, a count has none
const unitText = (text: string) => (text.includes(' ') ? text.slice(text.indexOf(' ') + 1) : '')

// Up and Down step a whole number by one and stop at 1. Typed that isn't a number steps from the value it replaces
function stepNumber(event: KeyboardEvent<HTMLInputElement>, grey: boolean, typed: string, now: string, put: (text: string) => void): void {
  const by = event.key === 'ArrowUp' ? 1 : event.key === 'ArrowDown' ? -1 : 0
  if (by === 0) return
  event.preventDefault()
  const from = /^\d+$/.test(typed) ? Number(typed) : /^\d+$/.test(now) ? Number(now) : 1
  if (!grey) put(String(Math.max(1, from + by)))
}

// A limit by its name, its value in a unit a person reads and, once set, the default it was changed from. Change turns the
// value into a field in the same place with its unit beside it, then Set and Cancel in place of Change. A value that isn't
// a number says so under the field. What the person typed stays until the core took the change
function LimitRow({ limit, whoFor }: { limit: Limit, whoFor: string[] }) {
  const { page, grey, kept } = useDrawing()
  const { constant, label } = limit
  const [value, who, opened, wrong] = [`limit:${constant}`, `who:${constant}`, `open:${constant}`, `wrong:${constant}`]
  const open = kept.drafts[opened] === '1'
  const typed = kept.drafts[value] ?? ''
  const picked = kept.drafts[who] ?? ''
  const plugin = whoFor.includes(picked) ? picked : ''
  const now = limit.allText ?? limit.fixedText
  const unit = unitText(now)
  // The refusal belongs to the text it was made for, so typing again takes it away
  const stored = kept.drafts[wrong] ?? ''
  const refused = stored.startsWith(`${typed}\u0000`) ? stored.slice(typed.length + 1) : null
  const ask = () => {
    const text = unit === '' || /[a-z]/i.test(typed) ? typed : `${typed} ${unit}`
    const change = limitChange(constant, text, plugin === '' ? null : plugin)
    if (change === null) return kept.keep(wrong, `${typed}\u0000${exampleFor(limit.unit)}`)
    page.ask(change, () => {
      kept.drop(value, typed)
      kept.drop(who, picked)
      kept.keep(opened, '')
    })
  }
  return (
    <div className="limit">
      <p className="limit-line">
        <span>{label}{limit.raised && <>{' '}<Word hue="warn">LOOSENED</Word></>}</span>
        {open ? (
          <span className="limit-edit">
            <Field
              num inputMode="numeric" role="spinbutton" aria-valuemin={1} aria-valuenow={/^\d+$/.test(typed) ? Number(typed) : undefined}
              onKeyDown={event => stepNumber(event, grey, typed, now.split(' ')[0]!, text => kept.keep(value, text))}
              aria-label={`New value for ${label}`} placeholder={now.split(' ')[0]} aria-invalid={refused === null ? undefined : true} field={value} value={typed} />
            {unit !== '' && <span className="muted">{unit}</span>}
            <span className="field">
              <select aria-label={`Who ${label} is set for`} aria-disabled={grey || undefined} value={plugin} onChange={event => kept.keep(who, event.target.value)}>
                <option value="">all plugins</option>
                {whoFor.map(id => <option key={id} value={id}>{id}</option>)}
              </select>
            </span>
          </span>
        ) : <span className="limit-now">{now}</span>}
        {!open && <span className="limit-default muted">{limit.allText === null ? '' : limit.fixedText}</span>}
        {open
          ? <span className="limit-acts"><Act act={ask}>Set</Act><Act act={() => kept.keep(opened, '')}>Cancel</Act></span>
          : <Act asks name={opened} label={`Change ${label}`} act={() => kept.keep(opened, '1')}>Change</Act>}
      </p>
      {open && refused !== null && <p className="limit-wrong"><Word hue="deny">REFUSED</Word>{` ${refused}`}</p>}
      {limit.plugins.length > 0 && <p className="muted limit-set">{[...limit.plugins.map(one => `${one.plugin}: ${one.text}`)].join(' · ')}</p>}
    </div>
  )
}

// One of several, drawn as the sheet's radio. Only the picked one is in the tab order, the arrow keys move between them
function Radio({ name, value, on, grey, pick, children }: { name: string, value: string, on: boolean, grey: boolean, pick: () => void, children: ReactNode }) {
  return <button type="button" role="radio" aria-checked={on} tabIndex={on ? 0 : -1} data-key={name} data-value={value} aria-disabled={grey || undefined} onClick={pick}>{children}</button>
}

// The arrow keys pick the radio before or after the one with the focus and move the focus to it, wrapping at the ends. A
// press in the delay does nothing, as a click does not
function step(event: KeyboardEvent<HTMLElement>, grey: boolean, pick: (value: string) => void): void {
  const by = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : event.key === 'ArrowUp' || event.key === 'ArrowLeft' ? -1 : 0
  if (by === 0 || !(event.target instanceof HTMLElement) || event.target.getAttribute('role') !== 'radio') return
  event.preventDefault()
  if (grey) return
  const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')]
  const next = all[(all.indexOf(event.target) + by + all.length) % all.length]!
  pick(next.dataset.value!)
  next.focus()
}

// Default or Customize at the top of Limits. Customize is the whole list, and it is where the page opens when a limit is
// already set. The core has no change that clears a limit, so Default only folds the list: what was set stays set and the
// line under the choice says how many
function Limits({ shown }: { shown: Screen }) {
  const { grey, kept } = useDrawing()
  const groups = [...new Set(shown.limits.map(limit => limit.group))]
  const set = shown.limits.filter(limit => limit.allText !== null || limit.plugins.length > 0).length
  const custom = (kept.drafts['limits-mode'] ?? (set > 0 ? 'customize' : 'default')) === 'customize'
  return (
    <section className="limits">
      <div className="limits-mode" role="radiogroup" aria-label="Limits" onKeyDown={event => step(event, grey, mode => kept.keep('limits-mode', mode))}>
        <Radio name="limits-default" value="default" on={!custom} grey={grey} pick={() => kept.keep('limits-mode', 'default')}>Default</Radio>
        <Radio name="limits-customize" value="customize" on={custom} grey={grey} pick={() => kept.keep('limits-mode', 'customize')}>Customize</Radio>
      </div>
      {!custom && (
        <p className="muted">
          {set === 0
            ? 'Every limit runs at its default'
            : `${set === 1 ? 'One limit you set keeps' : `${set} limits you set keep`} its value, Customize shows ${set === 1 ? 'it' : 'them'}. The rest run at their default`}
        </p>
      )}
      {custom && (
        <>
          <p className="muted">Each runs at its default unless you set a value, for all plugins or for one. Every change waits for your Confirm</p>
          <p className="muted limit-line limit-head" aria-hidden="true"><span>Limit</span><span>Now</span><span>Default</span><span /></p>
          {groups.map(group => (
            <div key={group} className="plugins limit-group">
              <h3>{group}</h3>
              {shown.limits.filter(limit => limit.group === group).map(limit => <LimitRow key={limit.constant} limit={limit} whoFor={shown.limitFor} />)}
            </div>
          ))}
        </>
      )}
    </section>
  )
}

// What the picked tab holds
const contents: Readonly<Record<Tab, (shown: Screen) => ReactNode>> = {
  start: shown => (shown.startup === null ? null : <Guide startup={shown.startup} folderSwitch={shown.folderSwitch} />),
  plugins: shown => <Plugins shown={shown} />,
  switches: shown => <Switches shown={shown} />,
  notes: shown => <NotesFolder shown={shown} />,
  identities: shown => <Identities shown={shown} />,
  limits: shown => <Limits shown={shown} />,
}

export function Panel({ shown }: { shown: Screen }) {
  const { kept } = useDrawing()
  return <div id="panel" className="panel" role="tabpanel" tabIndex={-1} aria-labelledby={`tab-${shown.tab}`}><Fragment key={`${shown.tab} ${kept.list?.visits ?? 0}`}>{contents[shown.tab](shown)}</Fragment></div>
}

// A tab's mark is one short line that never changes height: the count of the most severe word, deny before warn, and the
// rest as +N. What else waits is said in the tab itself
const SEVERITY = ['failed', 'refused', 'no reply', 'waiting', 'loosened']
function Mark({ mark }: { mark: string }) {
  const counts = mark === '' ? [] : mark.split(' · ').map(count => ({ n: Number(count.split(' ')[0]), word: count.slice(count.indexOf(' ') + 1) }))
    .sort((a, b) => SEVERITY.indexOf(a.word) - SEVERITY.indexOf(b.word))
  const [top, ...rest] = counts
  const more = rest.reduce((sum, count) => sum + count.n, 0)
  return (
    <span className="mark">
      {top !== undefined && <span data-status={top.word === 'failed' || top.word === 'refused' ? 'deny' : 'warn'}>{`${top.n}\u00a0${top.word}`}</span>}
      {more > 0 && <span className="more">{`+${more}`}</span>}
    </span>
  )
}

// The tabs whose mark can come
const MARKED: readonly Tab[] = ['plugins', 'switches', 'notes', 'identities', 'limits']

// Up and Down move between the tabs
export function TabList({ shown }: { shown: Screen }) {
  const { page, grey, kept } = useDrawing()
  // A press on the tab places its rows anew and goes to the first that needs the human
  const pick = (id: Tab) => {
    page.pickTab(id)
    if (id === 'plugins') kept.keepList?.(list => ({ visits: list.visits + 1 }))
  }
  const side = useHeight<HTMLElement>('--side')
  const move = (event: KeyboardEvent, at: number) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const next = shown.tabs[(at + step + shown.tabs.length) % shown.tabs.length]!
    page.pickTab(next.id)
    document.getElementById(`tab-${next.id}`)?.focus()
  }
  return (
    <nav ref={side} className="side" aria-label="Settings and hetu">
      <div role="tablist" aria-orientation="vertical" aria-label="Settings">
        {shown.tabs.map(({ id, label, mark }, at) => (
          <button
            key={id} type="button" id={`tab-${id}`} className="tab" data-key={`tab:${id}`} role="tab" aria-selected={id === shown.tab} aria-controls="panel"
            aria-label={mark === null ? label : `${label}, ${mark}`}
            tabIndex={id === shown.tab ? 0 : -1} aria-disabled={grey || undefined} onClick={() => pick(id)} onKeyDown={event => move(event, at)}
          >
            <span className="tab-name">{label}</span>
            {mark !== null ? <Mark mark={mark} /> : MARKED.includes(id) && <Mark mark="" />}
          </button>
        ))}
      </div>
    </nav>
  )
}

// What stays in reach whichever tab is picked
export function AppActions() {
  const { page } = useDrawing()
  return (
    <div className="app-actions">
      <Act act={() => page.relaunch()}>Restart hetu</Act>
      <Act act={() => page.quit()}>Quit</Act>
    </div>
  )
}
