// The tabs on the left, the picked one's content and Restart and Quit after it. Every string is drawn as text
import { createContext, Fragment, type InputHTMLAttributes, type KeyboardEvent, type ReactNode, useContext, useState } from 'react'
import type { Change } from '../../api/changes.ts'
import { grantSentence } from '../../api/trusted.ts'
import { Button } from './button.tsx'
import { useHeight } from './height.ts'
import type { Startup } from './startup.ts'
import { type Limit, limitChange, type PluginAction, type PluginRow, type Screen, type Switch, type Tab, type TrustedPage } from './view.ts'
import { Word } from './word.tsx'

// What the human left as it is for the window's life: each field half typed by its key and whether Advanced is open
export type Kept = {
  drafts: Readonly<Record<string, string>>
  keep(field: string, value: string): void
  // Only while it still holds the value
  drop(field: string, value: string): void
  advanced: boolean
  fold(open: boolean): void
}

export function useKept(): Kept {
  const [drafts, setDrafts] = useState<Kept['drafts']>({})
  const [advanced, fold] = useState(false)
  const keep = (field: string, value: string) => setDrafts(all => ({ ...all, [field]: value }))
  const drop = (field: string, value: string) => setDrafts(all => (all[field] === value ? { ...all, [field]: '' } : all))
  return { drafts, keep, drop, advanced, fold }
}

// Any control of the window draws from these. grey is whether the delay since the window showed or gained focus runs
export type Drawing = { page: TrustedPage, grey: boolean, kept: Kept }
export const DrawingContext = createContext<Drawing | null>(null)
const useDrawing = () => useContext(DrawingContext)!

// name is its data-key, by which focus finds what took its place. held greys it past the delay too
function Act({ name, label, why, held = false, asks, act, children }: { name?: string, label?: string, why?: string, held?: boolean, asks?: boolean, act: () => void, children: ReactNode }) {
  return <Button name={name} label={label} why={why} grey={useDrawing().grey || held} asks={asks} act={act}>{children}</Button>
}

function Field({ field, value, ...rest }: { field: string, value: string } & InputHTMLAttributes<HTMLInputElement>) {
  const { grey, kept } = useDrawing()
  return (
    <span className="field">
      <input {...rest} autoComplete="off" spellCheck={false} aria-disabled={grey || undefined} value={value} onChange={event => kept.keep(field, event.target.value)} />
    </span>
  )
}

// A change by what it changes, whichever way it goes
function nameOf(change: Change | null): string {
  return JSON.stringify(change, (key, value: unknown) => (key === 'on' ? undefined : value === 'item.on' || value === 'item.off' ? 'item' : value))
}

// What a change is for, for its control's label. name is its plugin's
function subjectOf(change: Change, name: string | undefined): string | null {
  switch (change.kind) {
    case 'item.on':
    case 'item.off': return `${name ?? change.plugin}: ${grantSentence(change.capability)}`
    case 'devMode': return `dev mode for ${name ?? change.plugin}`
    case 'exec.anyCommand': return `any command for ${name ?? change.plugin}`
    case 'skipVerification': return 'verification skipped'
    case 'identity.revoke': return `${JSON.stringify(change.field)} under ${change.root}`
    default: return null
  }
}

// What its control says with what it is for, its own text first
function labelOf(text: string, change: Change, name?: string): string | undefined {
  const subject = subjectOf(change, name)
  return subject === null ? undefined : `${text} ${subject}`
}

// A switch's line with the button that asks for its change, a new one once it turned, so a press under way on the last
// never turns it back
function SwitchLine({ row, className }: { row: Switch, className?: string }) {
  const { page } = useDrawing()
  const { line, change } = row
  const on = change !== null && (change.kind === 'item.on' || ('on' in change && change.on))
  const text = on ? 'Switch on' : 'Switch off'
  return (
    <p className={className}>
      {line}
      {change !== null && <Act key={String(on)} name={nameOf(change)} label={labelOf(text, change, row.name)} act={() => page.ask(change)}>{text}</Act>}
    </p>
  )
}

const switchLines = (rows: readonly Switch[], className?: string) => rows.map((row, at) => <SwitchLine key={row.change === null ? at : nameOf(row.change)} row={row} className={className} />)

// The Install button's controls: main's dialog for a zip or a folder, or a link whose release the core looks up
function InstallControls({ list, words, suggested }: { list: string, words: string, suggested: string }) {
  const { page, kept } = useDrawing()
  const field = `link:${list}`
  const link = kept.drafts[field] ?? suggested
  return (
    <div className="install-controls">
      <Act asks act={() => page.installer.pick('zip')}>Install from a zip</Act>
      <Act asks act={() => page.installer.pick('folder')}>Install from a folder</Act>
      <label>
        {`${words} `}
        <Field type="url" data-key={field} field={field} value={link} />
      </label>
      <Act act={() => page.installer.find(link)}>Find its release</Act>
    </div>
  )
}

// The startup flow: where it stands, each step's name a button going to it, then one step with what it has done and the
// control it offers, then Back and Next, a held Next with why under it, and Done and Go to Plugins only once the flow
// ended. An install stays a request here, so its Confirm is drawn above and waits out the delay
function Guide({ startup }: { startup: Startup }) {
  const { page, grey } = useDrawing()
  const step = startup.steps[startup.at]!
  const lastStep = startup.at === startup.steps.length - 1
  return (
    <section className="startup" aria-labelledby="startup-heading">
      <h2 id="startup-heading">Get started with hetu</h2>
      <ol className="guide-steps" aria-label="Steps">
        {startup.steps.map(({ title, done }, at) => (
          <li key={at} className={done === null ? undefined : 'done-step'}>
            <Button name={`guide-step:${at}`} current={at === startup.at} grey={grey} act={() => page.guideTo(at)}>{done === null ? title : `${title} (done)`}</Button>
          </li>
        ))}
      </ol>
      <div key={startup.at} className="guide-step">
        <h3>{`Step ${startup.at + 1} of ${startup.steps.length}: ${step.title}`}</h3>
        {step.lines.map((line, at) => <p key={at}>{line}</p>)}
        {step.done !== null && <p className="done">{step.done}</p>}
        {step.offers === 'folder' && <Act asks act={() => page.pickFolder()}>Pick a folder</Act>}
        {step.offers === 'install' && <InstallControls list="startup" words="or from a GitHub link, a suggestion to edit or replace" suggested={startup.suggested} />}
      </div>
      <p className="guide-moves">
        {startup.at > 0 && <Act name="guide-back" act={() => page.guideTo(startup.at - 1)}>Back</Act>}
        {!lastStep && <Act key="next" name="guide-next" why={startup.held === null ? undefined : 'guide-held'} held={startup.held !== null} act={() => page.guideTo(startup.at + 1)}>Next</Act>}
        {lastStep && !startup.due && <Act key="done" name="guide-next" act={() => page.leaveGuide()}>Done</Act>}
        {!startup.due && <Act act={() => page.leaveGuide()}>Go to Plugins</Act>}
      </p>
      {startup.held !== null && <p id="guide-held">{startup.held}</p>}
    </section>
  )
}

const actionLabels: Record<PluginAction, string> = {
  approve: 'Approve', 'switch-on': 'Switch on', 'switch-off': 'Switch off', stop: 'Stop', restart: 'Restart',
  reset: 'Reset', remove: 'Remove',
}
// The actions that take each other's place
const actionPlaces: Partial<Record<PluginAction, string>> = { 'switch-on': 'switch', 'switch-off': 'switch', stop: 'run', restart: 'run' }

function act(page: TrustedPage, plugin: string, action: PluginAction): void {
  if (action === 'stop') return page.stop(plugin)
  if (action === 'restart') return page.restart(plugin)
  const kinds = {
    approve: 'plugin.approve', 'switch-on': 'plugin.on', 'switch-off': 'plugin.off', reset: 'plugin.reset', remove: 'plugin.remove',
  } as const
  page.ask({ kind: kinds[action], plugin })
}

function Row({ row }: { row: PluginRow }) {
  const { page } = useDrawing()
  return (
    <div className="plugin">
      <p>{row.line}</p>
      {row.actions.map(action => (
        <Act key={action} name={`${row.key} ${actionPlaces[action] ?? action}`} label={`${actionLabels[action]} ${row.name}`} act={() => act(page, row.id, action)}>
          {actionLabels[action]}
        </Act>
      ))}
      {switchLines(row.items.map(({ line, on, capability }) => ({ line, change: { kind: on ? 'item.off' : 'item.on', plugin: row.id, capability } as Change, name: row.name })), 'item')}
      {switchLines(row.switches, 'item')}
    </div>
  )
}

const rows = (all: readonly PluginRow[]) => all.map(row => <Row key={row.key} row={row} />)

function Plugins({ shown }: { shown: Screen }) {
  return (
    <>
      <section className="plugins">
        <h2>Plugins</h2>
        <InstallControls list="list" words="or from a GitHub link" suggested="" />
        {rows(shown.plugins)}
      </section>
      <section className="install">
        <h2>Install</h2>
        <p>{shown.installNote}</p>
      </section>
    </>
  )
}

// What weakens hetu is folded, each still one click and its Confirm away. The summary says what failed, then what is
// off or loosened
function Advanced({ shown }: { shown: Screen }) {
  const { grey, kept } = useDrawing()
  const { failed, loosened } = shown.loosened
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
      <section className="controls">
        <h2>Security controls</h2>
        {rows(shown.controls)}
      </section>
      <section>
        <SwitchLine row={shown.confirmOff} />
      </section>
      {/* Dev mode is a group of settings, each loosening what loads */}
      <section>
        <h2>Dev</h2>
        {switchLines(shown.dev)}
      </section>
    </details>
  )
}

function Switches({ shown }: { shown: Screen }) {
  return (
    <>
      <section>
        <h2>Switches</h2>
        {switchLines(shown.switches)}
        <p>hetu recommends keeping every security plugin on</p>
      </section>
      <Advanced shown={shown} />
    </>
  )
}

function NotesFolder({ shown }: { shown: Screen }) {
  const { page } = useDrawing()
  return (
    <section className="luoshu">
      <h2>Notes folder</h2>
      <p>
        {shown.luoshu}
        <Act asks act={() => page.pickFolder()}>Pick a folder</Act>
      </p>
      {shown.folderWaits && <p>A new folder waits for your Confirm</p>}
    </section>
  )
}

// A field in quotes is drawn in a fixed-width face that wraps anywhere, so I and l read apart and its end stays in view
// however long it is
function Identities({ shown }: { shown: Screen }) {
  const { page } = useDrawing()
  return (
    <section className="identities">
      <h2>Identities</h2>
      <p>{shown.identities.about}</p>
      {shown.identities.rows.map(({ label, line, change }, at) => (
        <p key={change === null ? `${at} ${label}` : nameOf(change)} className="identity">
          <span className="label">{label}</span>
          {line}
          {change !== null && <Act name={nameOf(change)} label={labelOf('Revoke', change)} act={() => page.ask(change)}>Revoke</Act>}
        </p>
      ))}
    </section>
  )
}

// Its value and who it is for are kept until the core took the change
function LimitRow({ limit, whoFor }: { limit: Limit, whoFor: string[] }) {
  const { page, grey, kept } = useDrawing()
  const { constant, label } = limit
  const [value, who] = [`limit:${constant}`, `who:${constant}`]
  const typed = kept.drafts[value] ?? ''
  const picked = kept.drafts[who] ?? ''
  const plugin = whoFor.includes(picked) ? picked : ''
  const set = [...(limit.all !== null ? [`all: ${limit.all}`] : []), ...limit.plugins.map(one => `${one.plugin}: ${one.value}`)]
  const ask = () => {
    const change = limitChange(constant, typed, plugin === '' ? null : plugin)
    if (change === null) return page.say('Type a whole number from 1 up')
    page.ask(change, () => {
      kept.drop(value, typed)
      kept.drop(who, picked)
    })
  }
  return (
    <div className="limit">
      <p>{[label, `fixed ${limit.fixed}`, ...set].join(' · ')}</p>
      <Field inputMode="numeric" aria-label={`New value for ${label}`} field={value} value={typed} />
      <span className="field">
        <select aria-label={`Who ${label} is set for`} aria-disabled={grey || undefined} value={plugin} onChange={event => kept.keep(who, event.target.value)}>
          <option value="">all plugins</option>
          {whoFor.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </span>
      <Act act={ask}>Set</Act>
    </div>
  )
}

function Limits({ shown }: { shown: Screen }) {
  return (
    <section className="limits">
      <h2>Limits</h2>
      <p>Each runs at the fixed value unless you set one, for all plugins or for one. Every change waits for your Confirm</p>
      {shown.limits.map(limit => <LimitRow key={limit.constant} limit={limit} whoFor={shown.limitFor} />)}
    </section>
  )
}

// What the picked tab holds
const contents: Readonly<Record<Tab, (shown: Screen) => ReactNode>> = {
  start: shown => (shown.startup === null ? null : <Guide startup={shown.startup} />),
  plugins: shown => <Plugins shown={shown} />,
  switches: shown => <Switches shown={shown} />,
  notes: shown => <NotesFolder shown={shown} />,
  identities: shown => <Identities shown={shown} />,
  limits: shown => <Limits shown={shown} />,
}

export function Panel({ shown }: { shown: Screen }) {
  return <div id="panel" className="panel" role="tabpanel" tabIndex={-1} aria-labelledby={`tab-${shown.tab}`}>{contents[shown.tab](shown)}</div>
}

// Each count of a tab's mark in its own hue, its text as it is. A count of what failed ends in the word
function Mark({ mark }: { mark: string }) {
  return (
    <span className="mark">
      {mark.split(' · ').map((count, at) => (
        <Fragment key={at}>{at > 0 && ' · '}<span data-status={count.endsWith(' failed') ? 'deny' : 'warn'}>{count}</span></Fragment>
      ))}
    </span>
  )
}

// Up and Down move between the tabs
export function TabList({ shown }: { shown: Screen }) {
  const { page, grey } = useDrawing()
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
            tabIndex={id === shown.tab ? 0 : -1} aria-disabled={grey || undefined} onClick={() => page.pickTab(id)} onKeyDown={event => move(event, at)}
          >
            {label}
            {mark !== null && <>{' '}<Mark mark={mark} /></>}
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
