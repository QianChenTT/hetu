// What every control of the trusted window draws from and the controls the tabs share
import { createContext, type InputHTMLAttributes, type ReactNode, useContext, useState } from 'react'
import type { Change } from '../../api/changes.ts'
import { grantSentence } from '../../api/trusted.ts'
import { Button } from './button.tsx'
import type { TrustedPage } from './view.ts'

// What the human opened in the plugin list: the rows and the Install controls. visits counts each
// press on the tab, which places the rows anew, and landed is the last one that went to the first row in need
export type ListKept = { open: ReadonlySet<string>, install: boolean, visits: number, landed: number }

// What the human left as it is for the window's life: each field half typed by its key, whether Advanced is open and
// what is open in the plugin list
export type Kept = {
  drafts: Readonly<Record<string, string>>
  keep(field: string, value: string): void
  // Only while it still holds the value
  drop(field: string, value: string): void
  advanced: boolean
  fold(open: boolean): void
  list?: ListKept
  keepList?(change: (list: ListKept) => Partial<ListKept>): void
}

export const CLOSED: ListKept = { open: new Set(), install: false, visits: 0, landed: 0 }

export function useKept(): Kept {
  const [drafts, setDrafts] = useState<Kept['drafts']>({})
  const [advanced, fold] = useState(false)
  const [list, setList] = useState(CLOSED)
  const keep = (field: string, value: string) => setDrafts(all => ({ ...all, [field]: value }))
  const drop = (field: string, value: string) => setDrafts(all => (all[field] === value ? { ...all, [field]: '' } : all))
  const keepList = (change: (list: ListKept) => Partial<ListKept>) => setList(now => ({ ...now, ...change(now) }))
  return { drafts, keep, drop, advanced, fold, list, keepList }
}

// What stands at a place in the list: the Confirm or the note of a press there
// answering is an answer still on its way
export type Placed = { slot: string, node: ReactNode, answering?: boolean }

// Any control of the window draws from these. grey is whether the delay since the window showed or gained focus runs.
// waits is whether what asks for a change waits for main's own count too, as it does while one can apply with no Confirm
export type Drawing = { page: TrustedPage, grey: boolean, waits: boolean, holding: boolean, kept: Kept, confirm: Placed | null, notes: readonly Placed[] }
export const DrawingContext = createContext<Drawing | null>(null)
export const useDrawing = () => useContext(DrawingContext)!

// name is its data-key, by which focus finds what took its place. held greys it past the delay too. changes is for one
// that asks for a change
type ActProps = { name?: string, label?: string, why?: string, held?: boolean, asks?: boolean, changes?: boolean, act: () => void, children: ReactNode }
export function Act({ name, label, why, held = false, asks, changes = false, act, children }: ActProps) {
  const { grey, waits } = useDrawing()
  return <Button name={name} label={label} why={why} grey={grey || held || (changes && waits)} asks={asks} act={act}>{children}</Button>
}

// num is a number, drawn right-aligned in the sheet's narrow field
export function Field({ field, value, num = false, ...rest }: { field: string, value: string, num?: boolean } & InputHTMLAttributes<HTMLInputElement>) {
  const { grey, kept } = useDrawing()
  return (
    <span className={num ? 'field num' : 'field'}>
      <input {...rest} autoComplete="off" spellCheck={false} aria-disabled={grey || undefined} value={value} onChange={event => kept.keep(field, event.target.value)} />
    </span>
  )
}

// A yes or no drawn as the sheet's switch, its state as a word beside it. Each asks for a change
export function Toggle({ name, label, on, act }: { name: string, label: string, on: boolean, act: () => void }) {
  const { grey, waits } = useDrawing()
  return <button type="button" role="switch" aria-checked={on} data-key={name} aria-label={label} aria-disabled={grey || waits || undefined} onClick={act} />
}

// A choice's row: what it says, its switch and the switch's state as a word. The switch is a new one once it turned, so a
// press under way on the last never turns it back
type SwitchRowProps = { name: string, label: string, on: boolean, state: ReactNode, act: () => void, children: ReactNode }
export function SwitchRow({ name, label, on, state, act, children }: SwitchRowProps) {
  return (
    <div className="choice">
      <span>{children}</span>
      <Toggle key={String(on)} name={name} label={label} on={on} act={act} />
      <span className="muted">{state}</span>
    </div>
  )
}

// The request first in line stands at the top of the page already, so a way to it scrolls its heading to the top and
// focuses it
export function goToFirstRequest(): void {
  const heading = document.querySelector<HTMLElement>('.above .request h1')
  if (heading === null) return
  heading.scrollIntoView({ block: 'start' })
  heading.focus({ preventScroll: true })
}

// A fold's button, its mark the sheet's. head has the arrow keys move between it and the list's others
type FoldProps = { name: string, open: boolean, head?: boolean, children: ReactNode, toggle: () => void }
export function Fold({ name, open, head, children, toggle }: FoldProps) {
  return <button type="button" className="twist-name" data-key={name} data-head={head || undefined} aria-expanded={open} aria-disabled={useDrawing().grey || undefined} onClick={toggle}>{children}</button>
}

// A change by what it changes, whichever way it goes
export function nameOf(change: Change | null): string {
  return JSON.stringify(change, (key, value: unknown) => (key === 'on' ? undefined : value === 'item.on' || value === 'item.off' ? 'item' : value))
}

// What a change is for, for its control's label. name is its plugin's
export function subjectOf(change: Change, name?: string): string | null {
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
export function labelOf(text: string, change: Change, name?: string): string | undefined {
  const subject = subjectOf(change, name)
  return subject === null ? undefined : `${text} ${subject}`
}

// The Install button's controls: main's dialog for a zip or a folder, or a link whose release the core looks up
export function InstallControls({ list, words, suggested, mac = null }: { list: string, words: string, suggested: string, mac?: string | null }) {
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
      {mac !== null && <p className="muted">{mac}</p>}
    </div>
  )
}
