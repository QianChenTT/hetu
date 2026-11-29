// The views menu in the core layer, drawn in fixed styles no theme reaches: the theme the human picks, every declared
// view with its plugin's name, running or not, starred as a favorite and shown or hidden, and the keys two plugins bind
// with the owner the human picked. Everything is text. No plugin code runs in this page, so every event here is the
// human's
import type { RefObject } from 'react'
import { Dialog } from '../ui/dialog.tsx'

export type MenuData = {
  themes: { id: string, name: string }[]
  theme: string | null
  themeFallback: boolean
  // item is a status row item, which the layout keeps in the status row and no drag moves
  views: { key: string, name: string, title: string, item: boolean, running: boolean, favorite: boolean, instance: string | null, shown: boolean }[]
  conflicts: { key: string, plugins: { id: string, name: string }[], owner: string | null }[]
}

export type MenuActs = {
  pickTheme(id: string | null): void
  favorite(key: string, on: boolean): void
  show(instance: string): void
  hide(instance: string): void
  ownKey(key: string, plugin: string | null): void
}

type ChoiceProps = { label: string, options: { id: string, name: string }[], none: string, picked: string | null, pick: (id: string | null) => void }
function Choice({ label, options, none, picked, pick }: ChoiceProps) {
  return (
    <label className="menu-row">
      <span>{label}</span>
      <select value={picked ?? ''} onChange={({ target }) => pick(target.value === '' ? null : target.value)}>
        {[{ id: '', name: none }, ...options].map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
      </select>
    </label>
  )
}

// Each view or item with its star, its plugin's name and title and Hide or Show
function ViewList({ views, acts }: { views: MenuData['views'], acts: MenuActs }) {
  return (
    <ul className="menu-views">
      {views.map(({ key, name, title, running, favorite, instance, shown }) => (
        <li key={key} data-view={key} data-hetu-menu-view={key}>
          <button
            type="button" className="menu-star" title={favorite ? 'A favorite, which gets room first' : 'Make it a favorite, which gets room first'}
            onClick={() => acts.favorite(key, !favorite)}
          >
            {favorite ? '★' : '☆'}
          </button>
          <span className="menu-name">{`${name} · ${title}${running ? '' : ' (not running)'}`}</span>
          {instance !== null && running && <button type="button" onClick={() => (shown ? acts.hide(instance) : acts.show(instance))}>{shown ? 'Hide' : 'Show'}</button>}
        </li>
      ))}
    </ul>
  )
}

export function MenuBody({ data, acts }: { data: MenuData, acts: MenuActs }) {
  const views = data.views.filter(view => !view.item)
  const items = data.views.filter(view => view.item)
  return (
    <>
      <h2>Look</h2>
      <Choice label="Theme" options={data.themes} none="hetu" picked={data.theme} pick={acts.pickTheme} />
      {data.themeFallback && <p className="menu-note">This theme&apos;s editor colors are too close to read, so the editor keeps hetu&apos;s</p>}
      <h2>Views</h2>
      {views.length === 0 && <p className="menu-note">No plugin declares a view</p>}
      <ViewList views={views} acts={acts} />
      {/* Items sit in the status row, apart from the views a drag moves */}
      {items.length > 0 && <><h2>Status row</h2><ViewList views={items} acts={acts} /></>}
      {data.conflicts.length > 0 && <h2>Keys two plugins want</h2>}
      {data.conflicts.map(({ key, plugins, owner }) => (
        <Choice key={key} label={key} options={plugins} none="Neither" picked={owner} pick={id => acts.ownKey(key, id)} />
      ))}
    </>
  )
}

type ViewsMenuProps = { data: MenuData | null, acts: MenuActs, open: boolean, onClose: () => void, button: RefObject<HTMLElement | null> }
export function ViewsMenu({ data, acts, open, onClose, button }: ViewsMenuProps) {
  return (
    <Dialog name="views-menu" id="menu" label="Views and look" modal={false} focus="box" returnFocus="page" open={open} onClose={onClose} button={button}>
      <header><span>Views and look</span><button id="menu-close" type="button" onClick={onClose}>Close</button></header>
      <div id="menu-body">{data !== null && <MenuBody data={data} acts={acts} />}</div>
    </Dialog>
  )
}
