// The views menu in the core layer, drawn in fixed styles no theme reaches: dark or light and the theme the human picks,
// every declared view with its plugin's id, running or not, kept on screen first or not and shown or hidden, and the keys
// two plugins bind with the owner the human picked. Everything is text. No plugin code runs in this page, so every event
// here is the human's
import { type KeyboardEvent, type RefObject, useRef } from 'react'
import { Dialog } from '../ui/dialog.tsx'
import type { Look } from './settings.ts'

export type MenuData = {
  look: Look
  themes: { id: string, name: string }[]
  theme: string | null
  themeFallback: boolean
  // item is a status row item, which the layout keeps in the status row and no drag moves. favorite is a view the human
  // keeps, which gets room first
  views: { key: string, name: string, title: string, item: boolean, running: boolean, favorite: boolean, instance: string | null, shown: boolean }[]
  conflicts: { key: string, plugins: { id: string, name: string }[], owner: string | null }[]
}

export type MenuActs = {
  pickLook(look: Look): void
  pickTheme(id: string | null): void
  favorite(key: string, on: boolean): void
  show(instance: string): void
  hide(instance: string): void
  ownKey(key: string, plugin: string | null): void
}

// The arrow keys' step through a radio group
const STEPS: ReadonlyMap<string, number> = new Map([['ArrowDown', 1], ['ArrowRight', 1], ['ArrowUp', -1], ['ArrowLeft', -1]])

type ChoiceProps = { label: string, options: { id: string, name: string }[], none: string, picked: string | null, pick: (id: string | null) => void, quiet?: boolean }
// One of several: its name at second rank unless its group's heading says it, then a radio for each. The group is one Tab
// stop, on the radio that is picked, and the arrow keys move the pick (WAI-ARIA radio group)
function Choice({ label, options, none, picked, pick, quiet = false }: ChoiceProps) {
  const all = [{ id: '', name: none }, ...options]
  const move = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    const by = STEPS.get(event.key)
    if (by === undefined) return
    event.preventDefault()
    const to = (at + by + all.length) % all.length
    pick(all[to]!.id === '' ? null : all[to]!.id)
    event.currentTarget.closest('[role="radiogroup"]')?.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus()
  }
  return (
    <div role="radiogroup" aria-label={label}>
      {!quiet && <p className="menu-row muted">{label}</p>}
      {all.map(({ id, name }, at) => (
        <p key={id}>
          <button type="button" role="radio" aria-checked={(picked ?? '') === id} tabIndex={(picked ?? '') === id ? 0 : -1} onKeyDown={event => move(event, at)} onClick={() => pick(id === '' ? null : id)}>{name}</button>
        </p>
      ))}
    </div>
  )
}

// A row says the view as its tab does: its plugin's id and its title, the id always, so a view never reads as hetu's own.
// Each control names its view, so a reader hears which one it acts on. A status row item has its place whatever the room,
// so it has no keep
function ViewList({ views, acts, items = false }: { views: MenuData['views'], acts: MenuActs, items?: boolean }) {
  if (views.length === 0) return null
  return (
    <>
      <p className="menu-head muted"><span>{items ? '' : 'keep'}</span><span>view</span></p>
      <ul className="menu-views">
        {views.map(({ key, name, title, running, favorite, instance, shown }) => {
          const label = `${name} · ${title}`
          return (
            <li key={key} data-view={key} data-hetu-menu-view={key} data-hetu-menu-item={items ? '' : undefined}>
              {items
                ? <span className="menu-keep" />
                : <button type="button" role="checkbox" className="menu-keep" aria-checked={favorite} aria-label={`Keep ${label} on screen`} onClick={() => acts.favorite(key, !favorite)} />}
              <span className="menu-name">{`${label}${running ? '' : ' (not running)'}`}</span>
              {instance !== null && running && <button type="button" onClick={() => (shown ? acts.hide(instance) : acts.show(instance))}>{shown ? 'Hide' : 'Show'}</button>}
            </li>
          )
        })}
      </ul>
    </>
  )
}

export function MenuBody({ data, acts }: { data: MenuData, acts: MenuActs }) {
  const views = data.views.filter(view => !view.item)
  const items = data.views.filter(view => view.item)
  return (
    <>
      <h2 className="group">Look</h2>
      <Choice quiet label="Colors" options={[{ id: 'light', name: 'Light' }]} none="Dark" picked={data.look === 'light' ? 'light' : null} pick={id => acts.pickLook(id === 'light' ? 'light' : 'dark')} />
      {/* A theme is a choice only when a plugin offers one */}
      {data.themes.length > 0 && <Choice label="Theme" options={data.themes} none="hetu" picked={data.theme} pick={acts.pickTheme} />}
      {data.themeFallback && <p className="menu-note pad">This theme&apos;s editor colors are too close to read, so the editor keeps hetu&apos;s</p>}
      <h2 className="group">Views</h2>
      {views.length === 0 && <p className="menu-note pad">No plugin declares a view</p>}
      <ViewList views={views} acts={acts} />
      {/* Items sit in the status row, apart from the views a drag moves */}
      {items.length > 0 && <><h2 className="group">Status row</h2><ViewList views={items} acts={acts} items /></>}
      {data.conflicts.length > 0 && <h2 className="group">Keys two plugins want</h2>}
      {data.conflicts.map(({ key, plugins, owner }) => (
        <Choice key={key} label={key} options={plugins} none="Neither" picked={owner} pick={id => acts.ownKey(key, id)} />
      ))}
    </>
  )
}

type ViewsMenuProps = { data: MenuData | null, acts: MenuActs, open: boolean, onClose: () => void, button: RefObject<HTMLElement | null> }
export function ViewsMenu({ data, acts, open, onClose, button }: ViewsMenuProps) {
  // Opened by the keyboard, Escape gives focus back to the button that opened it (WAI-ARIA menu button), and opened by
  // the pointer to the note, where the pointer's work is. The button shows focus-visible only when the keyboard put focus
  // on it
  const viaKeys = useRef(false)
  const was = useRef(false)
  if (open && !was.current) viaKeys.current = button.current?.matches(':focus-visible') ?? false
  was.current = open
  return (
    <Dialog name="views-menu" id="menu" label="Views and look" modal={false} focus="box" returnFocus={viaKeys.current ? 'opener' : 'page'} open={open} onClose={onClose} button={button}>
      <header><span>Views and look</span><button id="menu-close" type="button" onClick={onClose}>Close</button></header>
      <div id="menu-body">{data !== null && <MenuBody data={data} acts={acts} />}</div>
      <p className="foot">A view you keep gets room first</p>
    </Dialog>
  )
}
