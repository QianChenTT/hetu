// The Plugins tab: what needs the human first, then the plugins of the plugin folder. Every string is drawn as text,
// and so are the parts of hetu the Switches tab draws with the same rows
import { type KeyboardEvent, type ReactNode, useLayoutEffect, useRef } from 'react'
import { Act, CLOSED, Fold, InstallControls, type Placed, subjectOf, Toggle, useDrawing } from './drawing.tsx'
import { Banner } from './banner.tsx'
import { effectOf, type Group, type Item, type PluginAction, type PluginRow, restOf, rowKeyOf, slotOf, slotsOf, type Switch } from './rows.ts'
import { useStay } from './stay.ts'
import { INSTALL_PLACE, type Screen, type TrustedPage } from './view.ts'
import { Word } from './word.tsx'

export const actionLabels: Record<PluginAction, string> = {
  approve: 'Approve', 'switch-on': 'Switch on', 'switch-off': 'Switch off', stop: 'Stop', restart: 'Restart', reset: 'Reset', remove: 'Remove',
}

export function act(page: TrustedPage, plugin: string, action: PluginAction, from: string | null = null): void {
  if (action === 'stop') return page.stop(plugin, from)
  if (action === 'restart') return page.restart(plugin, from)
  const kinds = {
    approve: 'plugin.approve', 'switch-on': 'plugin.on', 'switch-off': 'plugin.off', reset: 'plugin.reset', remove: 'plugin.remove',
  } as const
  page.ask({ kind: kinds[action], plugin }, undefined, from)
}

// A place in a row a press is made at. Its Confirm takes the place of what was pressed and its answer stands under it
// What was pressed stays in view, shown as asking, with its Confirm opening under it. answers are the places whose answer
// is drawn here. free leaves keeping its room to the row it is in
export function Slot({ slot, answers = [slot], free = false, head, children }: { slot: string, answers?: string[], free?: boolean, head?: ReactNode, children?: ReactNode }) {
  const { confirm, notes } = useDrawing()
  const here = confirm?.slot === slot
  const answering = notes.some(note => note.slot === slot && note.answering)
  const box = useStay<HTMLDivElement>((here || answering) && !free)
  return (
    <div ref={box} className="slot" data-asking={here || answering || undefined}>
      {head}
      {children}
      {here && confirm.node}
      {notes.filter(note => answers.includes(note.slot)).map(note => note.node)}
    </div>
  )
}

// What it says, its switch and the switch's state as a word, then what switching it does. A command grant draws each of its
// commands on a line of its own, in the fixed-width face
type ChoiceProps = { slot: string, sentence: string, commands?: string[], state: ReactNode, says: string[], label: string, on: boolean, act: () => void }
function Choice({ slot, sentence, commands = [], state, says, label, on, act }: ChoiceProps) {
  return (
    <Slot slot={slot}>
      <div className="choice">
        {/* What switching it does stays on its own line, so no grant has a line between it and the next switch */}
        <span>
          {sentence}
          {says.map((line, at) => <span key={at} className="muted">{` · ${line}`}</span>)}
          <Commands commands={commands} />
        </span>
        {/* A new one once it turned, so a press under way on the last never turns it back */}
        <Toggle key={String(on)} name={slot} label={label} on={on} act={act} />
        <span className="muted">{state}</span>
      </div>
    </Slot>
  )
}

// Each command as the line that runs it
export function Commands({ commands }: { commands: readonly string[] }) {
  if (commands.length === 0) return null
  return <span className="commands">{commands.map((command, at) => <span key={at} className="label">{command}</span>)}</span>
}

// Asking while its Confirm stands or its answer is on its way
export function useAsking(slot: string): boolean {
  const { confirm, notes } = useDrawing()
  return confirm?.slot === slot || notes.some(note => note.slot === slot && note.answering)
}

function GrantChoice({ row, item }: { row: PluginRow, item: Item }) {
  const { page } = useDrawing()
  const { capability, on, sentence, state, says } = item
  const slot = slotOf.item(row, item)
  return (
    <Choice
      slot={slot} sentence={sentence} commands={item.commands} state={state} says={says} label={`${row.name}: ${sentence}`} on={on}
      act={() => page.ask({ kind: on ? 'item.off' : 'item.on', plugin: row.id, capability }, undefined, slot)}
    />
  )
}

// Any command by its name and its state alone while it is off. On, it is warn with what it lets the plugin do
function RowSwitch({ row, line: { change, says, name } }: { row: PluginRow, line: Switch }) {
  const { page } = useDrawing()
  if (change === null || !('on' in change)) return null
  const slot = slotOf.any(row)
  const on = !change.on
  return (
    <Choice
      slot={slot} sentence="Any command" state={on ? <Word hue="warn">ON</Word> : 'off'} says={on && says !== undefined ? [says] : []}
      label={subjectOf(change, name)!} on={on} act={() => page.ask(change, undefined, slot)}
    />
  )
}

// Its approval stands first at the top of the page already, so its main action goes there and asks nothing
function review(): void {
  const heading = document.querySelector<HTMLElement>('.above .request h1')
  if (heading === null) return
  heading.scrollIntoView({ block: 'start' })
  heading.focus({ preventScroll: true })
}

function Do({ row, action, slot }: { row: PluginRow, action: PluginAction, slot: string }) {
  const { page } = useDrawing()
  if (action === 'approve' && row.review) return <Act key="review" name={slot} label={`Go to the request for ${row.name}`} act={review}>Go to its request</Act>
  // Its approval is asked already and waits behind others, so it says so and offers nothing
  if (action === 'approve' && row.behind > 0) return <span className="muted">{`Waits behind ${row.behind} request${row.behind === 1 ? '' : 's'}`}</span>
  // A plugin, a part or a control is switched by the sheet's switch, so its mark never changes width. Its Confirm is the same
  // one the button asked, since the press goes through act
  if (action === 'switch-on' || action === 'switch-off') {
    return <Toggle key={action} name={slot} label={row.name} on={action === 'switch-off'} act={() => act(page, row.id, action, slot)} />
  }
  return (
    <Act key={action} name={slot} label={`${actionLabels[action]} ${row.name}`} asks={UNDOABLE.includes(action)} act={() => act(page, row.id, action, slot)}>{actionLabels[action]}</Act>
  )
}

function ActionLine({ row, action, bare = false }: { row: PluginRow, action: PluginAction, bare?: boolean }) {
  const slot = slotOf.action(row, action)
  return (
    <Slot slot={slot}>
      <div className={bare ? 'action bare' : 'action'}>
        <Do row={row} action={action} slot={slot} />
        {!bare && <span className="muted">{effectOf(action, row)}</span>}
      </div>
    </Slot>
  )
}

const UNDOABLE: readonly PluginAction[] = ['reset', 'remove']

// Each item with its switch, then what can be done with the plugin and what each does. What can't be undone stands last,
// ruled off, as buttons alone: what each deletes and that it can't be undone are said once, in its Confirm
function Opened({ row }: { row: PluginRow }) {
  const rest = restOf(row).filter(action => !UNDOABLE.includes(action))
  const undoable = restOf(row).filter(action => UNDOABLE.includes(action))
  return (
    <>
      {row.applies !== null && <p className="muted">{row.applies}</p>}
      {(row.items.length > 0 || row.switches.length > 0) && (
        <div className="choices" role="group" aria-label={`What ${row.name} may do`}>
          {row.items.map(item => <GrantChoice key={slotOf.item(row, item)} row={row} item={item} />)}
          {row.switches.map((line, at) => <RowSwitch key={at} row={row} line={line} />)}
        </div>
      )}
      {(rest.length > 0 || (row.main !== null && row.main !== 'switch-off' && !UNDOABLE.includes(row.main))) && (
        <div className="actions-of">
          {row.main !== null && row.main !== 'switch-off' && !UNDOABLE.includes(row.main) && (
            <div className="action">
              <span className="muted">{actionLabels[row.main]}</span>
              <span className="muted">{effectOf(row.main, row)}</span>
            </div>
          )}
          {rest.map(action => <ActionLine key={action} row={row} action={action} />)}
        </div>
      )}
      <p className="muted facts">{row.facts}</p>
      {undoable.length > 0 && (
        <div className="apart">
          {undoable.map(action => <ActionLine key={action} row={row} action={action} bare />)}
        </div>
      )}
    </>
  )
}

// What it may do is in view with no press. A plugin refused has none to show
function AtRest({ row }: { row: PluginRow }) {
  return (
    <>
      {row.applies !== null && <p className="muted">{row.applies}</p>}
      {row.items.length > 0 && (
        <ul className="muted" aria-label={`What ${row.name} may do`}>
          {row.items.map(item => (
            <li key={slotOf.item(row, item)}>
              {item.sentence}
              {item.state !== 'on' && <span className="muted">{item.state === 'off' ? ' · off' : ' · asks at first use'}</span>}
              <Commands commands={item.commands} />
            </li>
          ))}
        </ul>
      )}
      {row.switches.map(({ line, change, says }, at) => change !== null && 'on' in change && !change.on && <p key={at}><Word hue="warn">ON</Word>{` Any command, ${says}`}</p>)}
      {row.items.length === 0 && row.risk !== null && <p className="muted">It was granted nothing</p>}
    </>
  )
}

// The way on for a plugin a limit stopped
function LimitsWay() {
  const { page } = useDrawing()
  return <Act name="go-limits" act={() => page.pickTab('limits')}>Go to Limits</Act>
}

const of = (notes: readonly Placed[], rowKey: string) => notes.filter(({ slot }) => rowKeyOf(slot) === rowKey)

// A plugin's row, or where the row of one removed was, which keeps its place until the list is placed anew
function Entry({ name, rowKey, row }: { name: string, rowKey: string, row: PluginRow | null }) {
  const { kept, confirm, notes } = useDrawing()
  const at = confirm !== null && rowKeyOf(confirm.slot) === rowKey ? confirm.slot : null
  const box = useStay<HTMLElement>(at !== null || of(notes, rowKey).some(note => note.answering))
  if (row === null) {
    return (
      <section ref={box} className="entry" data-row={rowKey}>
        <div className="entry-head"><span className="gone muted" data-key={rowKey} tabIndex={-1}>{name}</span></div>
        {of(notes, rowKey).at(-1)?.node}
      </section>
    )
  }
  const main = slotOf.main(row)
  // A Confirm that stands in the row opened keeps it open
  const open = (kept.list ?? CLOSED).open.has(rowKey) || (at !== null && at !== main)
  const drawn = open ? slotsOf(row) : [main]
  // The last answer to a press whose place went stands at the row's head
  const homeless = of(notes, rowKey).findLast(({ slot }) => !drawn.includes(slot))
  const toggle = () => kept.keepList?.(list => {
    const next = new Set(list.open)
    if (!next.delete(rowKey)) next.add(rowKey)
    return { open: next }
  })
  const head = (
    <div className="entry-head">
      <Fold name={rowKey} open={open} head toggle={toggle}>{name}</Fold>
      <span className="risk muted">{row.risk}</span>
      <span className="word">{row.word.hue === null ? row.word.text : <Word hue={row.word.hue}>{row.word.text}</Word>}</span>
      <span className="do">{row.main !== null && at !== main && <Do row={row} action={row.main} slot={main} />}</span>
    </div>
  )
  return (
    <section ref={box} className="entry" data-row={rowKey} data-needs={row.word.hue !== null || undefined}>
      <Slot slot={main} answers={homeless === undefined ? [main] : [main, homeless.slot]} free={!open} head={head} />
      {/* An approval's Confirm says what is asked for, so the row doesn't say it twice */}
      {!(at === main && row.word.text === 'waiting') && (
        <div className="entry-body">
          {row.what !== null && <p className="muted">{row.what}</p>}
          {row.locked && <p>Locked while the security view is off</p>}
          {row.why !== null && <p>{row.why}</p>}
          {row.limitsWay && <p><LimitsWay /></p>}
          {row.effect !== null && <p className="muted">{row.effect}</p>}
          {open ? <Opened row={row} /> : <AtRest row={row} />}
        </div>
      )}
    </section>
  )
}

// rank orders the rows that need the human: what waits, then what failed, then what was refused
type Seat = { group: Group, rank: number }
type Seated = { key: string, id: string, row: PluginRow | null, seat: Seat }

const ranks = ['waiting', 'failed', 'no reply', 'refused']
const seatOf = (row: PluginRow): Seat => ({ rank: ranks.indexOf(row.word.text), group: row.group })

// Rows stay where they were drawn while the tab is in view, so an answer never moves one from under the pointer. They are
// placed anew with the tab and while no press counts
function useSeats(rows: readonly PluginRow[]): Seated[] {
  const { grey, notes } = useDrawing()
  const seats = useRef(new Map<string, Seat>())
  const seated: Seated[] = rows.map(row => ({ key: row.key, id: row.id, row, seat: (grey ? undefined : seats.current.get(row.key)) ?? seatOf(row) }))
  for (const gone of new Set(notes.map(({ slot }) => rowKeyOf(slot)))) {
    const seat = seats.current.get(gone)
    if (seat !== undefined && !rows.some(row => row.key === gone)) seated.push({ key: gone, id: gone.slice(gone.indexOf(':') + 1), row: null, seat })
  }
  seated.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : a.key < b.key ? -1 : 1))
  useLayoutEffect(() => {
    for (const { key, seat: at } of seated) seats.current.set(key, at)
  })
  return seated
}

const entries = (all: Seated[]) => all.map(({ key, id, row }) => <Entry key={key} rowKey={key} name={row?.name ?? id} row={row} />)

// Up and Down move between the rows and the fold. Tab goes through every control as before
function move(event: KeyboardEvent<HTMLElement>): void {
  const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
  if (step === 0 || !(event.target instanceof HTMLElement) || event.target.dataset.head === undefined) return
  const heads = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-head]')]
  const next = heads[heads.indexOf(event.target) + step]
  if (next === undefined) return
  event.preventDefault()
  next.focus()
}

// A group of rows under a heading in capitals over a rule: what ships with hetu and is no plugin, or the security controls.
// Every row is drawn, none folded away, in the order of its id so a press never moves one. The rows are the Plugins tab's,
// the same switch, actions and words
export function RowGroup({ rows, title }: { rows: readonly PluginRow[], title: string }) {
  const seated = useSeats(rows)
  if (seated.length === 0) return null
  return (
    <section className="plugins parts" onKeyDown={move}>
      <h3>{title}</h3>
      {entries(seated)}
    </section>
  )
}

export const Parts = ({ shown }: { shown: Screen }) => <RowGroup rows={shown.parts} title="Parts of hetu" />

export const isMac = () => typeof navigator !== 'undefined' && /Mac/.test(navigator.platform ?? '')

// The gate off means no grant is checked, which every plugin row below leans on. Stands while it is true
function GateOff() {
  const { page, kept } = useDrawing()
  const goto = () => {
    page.pickTab('switches')
    kept.fold(true)
    setTimeout(() => document.querySelector<HTMLElement>('[data-row="core:gate"] [data-head]')?.focus(), 60)
  }
  return (
    <Banner word="OFF" hue="warn" action="Go to the gate" act={goto}>The gate is off, so no grant below is checked</Banner>
  )
}

export function Plugins({ shown }: { shown: Screen }) {
  const { kept, notes } = useDrawing()
  const { visits, landed } = kept.list ?? CLOSED
  const none = !shown.plugins.some(row => row.key.startsWith('folder:'))
  // With no plugin the install area is open, since it is what the empty tab asks for
  const install = (kept.list ?? CLOSED).install || none
  // A press on the tab goes to the first row that needs the human
  useLayoutEffect(() => {
    if (visits === landed) return
    document.querySelector<HTMLElement>('[data-needs] [data-head]')?.focus()
    kept.keepList?.(() => ({ landed: visits }))
  }, [visits, landed, kept])
  const seated = useSeats(shown.plugins)
  const inGroup = (group: Group) => seated.filter(({ seat }) => seat.group === group).sort((a, b) => a.seat.rank - b.seat.rank)
  const [needs, yours] = [inGroup('needs'), inGroup('yours')]
  return (
    <section className="plugins" onKeyDown={move}>
      {shown.gateOff && <GateOff />}
      <div className="list-head">
        {!none && <Fold name="install" open={install} toggle={() => kept.keepList?.(list => ({ install: !list.install }))}>Install a plugin</Fold>}
      </div>
      {install && <InstallControls list="list" words="or from a GitHub link" suggested="" mac={isMac() ? shown.installNote : null} />}
      {notes.find(note => note.slot === INSTALL_PLACE)?.node}
      {needs.length > 0 && <h3>Needs you</h3>}
      {entries(needs)}
      {yours.length > 0 && <h3>Your plugins</h3>}
      {entries(yours)}
      {none && <p className="muted empty">No plugin is installed yet</p>}
    </section>
  )
}
