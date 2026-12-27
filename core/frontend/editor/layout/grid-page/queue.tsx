import type { KeyboardEvent, MouseEvent, WheelEvent } from 'react'
import type { Box, Key } from '../grid/index.ts'
import { handleQueued } from './carrying.tsx'
import { act, at, keepFocus, overLines, type Shown } from './drawing.ts'
import type { QueueItem } from './shapes.ts'
import { stops } from './tab-order.ts'
import { fullName } from './words.ts'
import { type Direction, nextWindow } from './zones.ts'

// The queue drawn in the lights' layer, over every view. At rest each waiting window is a small outline low at the left edge, all of them
// one button with their count. Open, each is a card with its view live under it, which the layers stand there (layers.ts). A
// card is hetu's own cover over its view: on every step where the view is seen the card takes the pointer in its place

// How much of the way to a card its words come in over
const words = (card: number) => Math.max(0, card * 4 - 3)

// Why nothing of its view shows, '' when it does
const blankSaid = ({ down, opened }: QueueItem, owner: string) => (down ? `${owner} isn’t running` : opened ? '' : 'not opened yet')

const ARROWS: Record<string, Direction> = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }

const cardOf = (id: Key | undefined) => (id === undefined ? null : document.querySelector<HTMLElement>(`[data-grid-queued="${CSS.escape(id)}"]`))

// Where a key goes from a card: the arrows to the card that way, Home and End to the ends, Tab to the next and round through what is
// live in the bar. null for a key that goes nowhere
function keyTarget({ key, shiftKey }: KeyboardEvent, cards: ReadonlyMap<Key, Box>, from: Key): HTMLElement | null {
  const direction = ARROWS[key]
  if (direction !== undefined) return cardOf(nextWindow(cards, from, direction) ?? from)
  if (key === 'Home' || key === 'End') return cardOf([...cards.keys()].at(key === 'Home' ? 0 : -1))
  if (key !== 'Tab') return null
  const all = stops()
  const next = all.indexOf(document.activeElement as HTMLElement) + (shiftKey ? -1 : 1)
  return all.at(next % all.length) ?? null
}

// The card focus is on, whose landing shows again once the pointer leaves another
const focused = () => document.activeElement?.closest<HTMLElement>('[data-grid-queued]')?.dataset.gridQueued ?? null

function Card({ item, ...shown }: Shown & { item: QueueItem }) {
  const { grid, state } = shown
  const { open } = state.queue
  const { id, title, owner, keys, box, card, show, hidden, label } = item
  const blank = blankSaid(item, state.views.get(item.shown)?.owner ?? '')
  const more = keys.length - 1
  const name = `${owner === '' ? title : fullName(owner, title)}${more > 0 ? ` and ${more} more` : ''}`
  const point = (to: () => string | null) => () => { if (open) grid.pointAt(to()) }
  return (
    <button
      type="button" className="grid-card" data-grid-queued={id} data-cover={open || show > 0 ? '' : undefined} data-blank={show === 0 || blank !== '' ? '' : undefined}
      style={{ ...at(box), visibility: hidden ? 'hidden' : undefined }} tabIndex={open ? 0 : -1} aria-hidden={open ? undefined : true}
      aria-label={`Bring back ${[name, blank].filter(each => each !== '').join(', ')}`} title={open ? item.reason : undefined} onMouseDown={keepFocus} onPointerDown={handleQueued(shown, id)}
      onPointerEnter={point(() => id)} onPointerLeave={point(focused)} onFocus={() => { if (open) grid.reachQueued(id) }} onBlur={point(() => null)}
      onClick={({ nativeEvent }) => { if (open && nativeEvent.isTrusted) act(shown, () => grid.bringBack(id)) }}
    >
      {card > 0 && (
        <span className="grid-card-label" data-two={label?.two === true ? '' : undefined} style={{ width: label?.width, opacity: words(card) }}>
          <span className="grid-card-title"><bdi className="grid-name">{title}</bdi>{more > 0 && <span className="grid-owner">{`+${more}`}</span>}</span>
          {owner !== '' && <span className="grid-owner">{owner}</span>}
        </span>
      )}
      {blank !== '' && card > 0 && <span className="grid-card-blank" style={{ opacity: words(card) }}>{blank}</span>}
    </button>
  )
}

export function QueueLayer(shown: Shown) {
  const { grid, state } = shown
  const { open, count, items, button, veil, preview } = state.queue
  if (items.length === 0 && veil === 0) return null
  const key = (event: KeyboardEvent) => {
    const from = focused()
    if (!open || !event.nativeEvent.isTrusted || event.altKey || event.ctrlKey || event.metaKey || from === null) return
    const to = keyTarget(event, new Map(items.filter(each => !each.leaving).map(each => [each.id, each.box])), from)
    if (to === null) return
    event.preventDefault()
    to.focus({ preventScroll: true })
  }
  // A press on nothing leaves it once the button is up, so what is under it hears no release
  const leave = ({ nativeEvent, target, currentTarget }: MouseEvent) => {
    if (open && nativeEvent.isTrusted && target === currentTarget) act(shown, () => grid.openQueue(false))
  }
  return (
    <div
      className="grid-queue-layer" data-grid-queue-layer="" data-open={open ? '' : undefined} role={open ? 'dialog' : undefined} aria-label={open ? `Queue, ${count} waiting` : undefined}
      onKeyDown={key} onMouseDown={keepFocus} onClick={leave} onWheel={({ deltaY }: WheelEvent) => grid.scrollQueue(deltaY)}
    >
      {!open && count > 0 && (
        <button
          type="button" className="grid-outlines" data-grid-queue="" style={{ ...at(button), opacity: 1 - veil }} aria-haspopup="dialog" aria-label={`Queue, ${count} waiting`}
          onMouseDown={keepFocus} onClick={({ nativeEvent }) => { if (nativeEvent.isTrusted) act(shown, () => grid.openQueue(true)) }}
        ><span className="grid-queue-count">{count}</span></button>
      )}
      {items.map(item => <Card key={item.id} {...shown} item={item} />)}
      {preview !== null && <div className="grid-preview" style={at(overLines(preview, state.room))} />}
    </div>
  )
}
