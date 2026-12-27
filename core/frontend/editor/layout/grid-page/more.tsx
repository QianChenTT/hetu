import { type FocusEvent, type KeyboardEvent, type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { keepHeldKey } from '../../acts.ts'
import type { Key } from '../grid/index.ts'
import { act, keepFocus, type Shown } from './drawing.ts'
import { movedUnder } from './press.ts'
import type { Head } from './shapes.ts'
import { fullName, ownerSaid, titleOf } from './words.ts'

// `+n` in the head of a window with more tabs than fit, and the list it opens: every view of the window with its owner, the
// shown one marked. It lies over the views in the lights' layer, and while it is open no frame takes the pointer, so a press
// on one closes it and is heard by none

const LISTING = 'gridListing'

type Props = Shown & { view: Key, tabs: readonly Key[], more: NonNullable<Head['more']> }

export function More({ view, tabs, more, ...shown }: Props) {
  const { state } = shown
  const button = useRef<HTMLButtonElement>(null)
  const [asked, setOpen] = useState(false)
  // A drag, a motion or the map puts it away
  const busy = state.moving || state.dragging !== null || state.arranging
  const open = asked && !busy
  useEffect(() => {
    if (asked && busy) setOpen(false)
  }, [asked, busy])
  const press = ({ nativeEvent }: MouseEvent) => {
    if (!nativeEvent.isTrusted) return
    keepHeldKey()
    if (open) close(true)
    else setOpen(true)
  }
  const close = (refocus: boolean) => {
    setOpen(false)
    if (refocus) button.current?.focus()
  }
  return (
    <>
      <button
        ref={button} type="button" className="grid-more" style={{ width: more.width }} data-grid-more={view} aria-haspopup="menu" aria-expanded={open}
        aria-label={`${more.keys.length} more ${more.keys.length === 1 ? 'view' : 'views'} in this window`} title={more.keys.map(key => fullName(state.views.get(key)?.owner ?? '', titleOf(state.arrangement, state.views, key))).join('\n')}
        onMouseDown={keepFocus} onClick={press}
      >{`+${more.keys.length}`}</button>
      {open && createPortal(<List {...shown} view={view} tabs={tabs} button={button.current!} close={close} />, document.querySelector('.grid-lights')!)}
    </>
  )
}

function List({ view, tabs, button, close, ...shown }: Shown & Pick<Props, 'view' | 'tabs'> & { button: HTMLElement, close(refocus: boolean): void }) {
  const { grid, state } = shown
  const list = useRef<HTMLDivElement>(null)
  const titles = tabs.map(each => titleOf(state.arrangement, state.views, each))
  // Under the button and inside the layer, whatever stands there by now
  useLayoutEffect(() => {
    const element = list.current!
    const layer = element.parentElement!.getBoundingClientRect()
    const { left, bottom } = button.getBoundingClientRect()
    element.style.left = `${Math.max(0, Math.min(left - layer.left, layer.width - element.offsetWidth))}px`
    element.style.top = `${bottom - layer.top}px`
    element.style.maxHeight = `${layer.bottom - bottom}px`
    if (!element.contains(document.activeElement)) element.querySelector<HTMLElement>('[aria-checked="true"]')?.focus()
  })
  useLayoutEffect(() => {
    document.documentElement.dataset[LISTING] = ''
    movedUnder()
    return () => {
      delete document.documentElement.dataset[LISTING]
      movedUnder()
    }
  }, [])
  const latest = useRef(close)
  latest.current = close
  useEffect(() => {
    const press = (event: PointerEvent) => {
      const on = event.target as Element
      if (event.isTrusted && !list.current!.contains(on) && !button.contains(on)) latest.current(list.current!.contains(document.activeElement))
    }
    window.addEventListener('pointerdown', press, true)
    return () => window.removeEventListener('pointerdown', press, true)
  }, [button])
  const key = (event: KeyboardEvent) => {
    if (!event.nativeEvent.isTrusted) return
    const items = [...list.current!.querySelectorAll<HTMLElement>('button')]
    const now = items.indexOf(document.activeElement as HTMLElement)
    const to = { ArrowDown: now + 1, ArrowUp: now - 1, Home: 0, End: items.length - 1 }[event.key]
    if (to === undefined && event.key !== 'Escape' && event.key !== 'Tab') return
    event.preventDefault()
    event.stopPropagation()
    if (to === undefined) return close(true)
    items[(to + items.length) % items.length]?.focus()
  }
  // Focus moved elsewhere by anything else
  const blur = ({ relatedTarget }: FocusEvent) => {
    if (relatedTarget !== null && !list.current!.contains(relatedTarget) && relatedTarget !== button) close(false)
  }
  return (
    <div ref={list} className="grid-list" role="menu" aria-label="Views in this window" data-grid-list={view} onKeyDown={key} onBlur={blur}>
      {tabs.map((each, at) => {
        const title = titles[at]!
        const owner = state.views.get(each)?.owner ?? ''
        const pick = ({ nativeEvent }: MouseEvent) => {
          if (!nativeEvent.isTrusted) return
          keepHeldKey()
          close(false)
          act(shown, () => grid.pick(each))
          document.querySelector<HTMLElement>(`[data-grid-tab="${CSS.escape(each)}"]`)?.focus()
        }
        return (
          <button key={each} type="button" role="menuitemradio" tabIndex={-1} aria-checked={each === view} aria-label={fullName(owner, title)} title={fullName(owner, title)} onClick={pick}>
            <bdi className="grid-name">{title}</bdi>{ownerSaid(title, owner, titles) !== '' && <span className="grid-owner">{owner}</span>}
          </button>
        )
      })}
    </div>
  )
}
