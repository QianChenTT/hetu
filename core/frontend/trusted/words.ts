// The words the trusted window says about what a press or a Confirm did, and the size of a Confirm's lines, kept apart
// from the page's logic in view.ts
import { type Change } from '../../api/changes.ts'
import { describeChange } from '../../api/describe.ts'

// What stands under a Confirm while main keeps it grey for longer than its count takes: a plugin or the machine keeps main
// busy, or main never answered that this window is drawn. The startup flow can't be closed, so it names Restart
export const BUSY = 'hetu is busy, so Confirm waits'
export const cannotTell = (due: boolean): string =>
  `hetu can’t tell this window is drawn. ${due ? 'Restart hetu' : 'Close it and open it again'}`

// What a refused Confirm or change tells the human
export const notes: Readonly<Record<string, string>> = Object.freeze({
  throttled: 'Too soon after the window showed or this request came first in line, or no click or key press came with it. Read the change, then confirm',
  invalid: 'What you typed doesn’t match',
  stale: 'The settings changed since this was asked. Ask again',
  failed: 'hetu couldn’t record or apply the change, so nothing changed. Try again in a moment',
  'not-found': 'That request is gone',
})

// What a change refused because hetu stopped tells the human, wherever it was pressed
export const HETU_STOPPED = 'hetu stopped before this change was made, so nothing changed'

// What a press in the list that hetu turned down tells the human there, beside the row's own state: what refused and one
// way on. The rest are said as anywhere else
export const inList: Readonly<Record<string, string>> = Object.freeze({
  unavailable: 'hetu can’t start it now. Try again in a moment',
  'switched-off': 'It is switched off. Switch it on to start it',
  stopped: 'hetu is closing, so nothing starts now',
  'not-granted': 'Only hetu’s own parts are stopped and started this way. Use its switch',
  'not-found': 'hetu no longer lists this plugin. Pick the tab again to see the list as it is',
  stale: 'The settings changed since this was asked, so nothing changed. Ask again to see it as it is now',
})

// What a refused request tells the human. A Confirm refused too soon has its own words in notes
export const TOO_SOON = 'Too soon after the window showed or gained focus. Wait a moment, then ask again'
// Said nowhere: a plugin whose approval waits behind another says so on its row
export const REQUEST_REFUSED = 'Too many requests are waiting or no click or key press came with this one. Answer or cancel some, then ask again'

// What a Confirm or a press applied, said where it was pressed. A switch says it itself
export const done: Readonly<Partial<Record<Change['kind'], string>>> = Object.freeze({
  'plugin.approve': 'Approved', 'plugin.on': 'Switched on', 'plugin.off': 'Switched off', 'plugin.reset': 'Reset', 'plugin.remove': 'Removed',
})
// What switching a read grant off tells the person where they pressed, since it applies with no Confirm and takes nothing back
export const READ_OFF = 'It keeps what it already read'
export const CONFIRMED = 'Confirmed'
// The plugins an install put in, said once it applied, at once or on its Confirm
export const installedText = ({ plugins }: Extract<Change, { kind: 'plugin.install' }>) => `Installed ${plugins.map(({ id }) => id).join(', ')}`
export const CANCELLED = 'Cancelled, nothing changed'

// The lines a Confirm for a change takes below its heading: the core's notes, which the page has the words of, and for an
// approval what it asks for, which only the core reads, so a usual count
const APPROVAL_LINES = 4
// A list of notes takes half a line of its own below the heading
export function sizeOf(change: Change): number {
  const lines = describeChange(change).notes.length + (change.kind === 'plugin.approve' ? APPROVAL_LINES : 0)
  return lines === 0 ? 0 : lines + 0.5
}
