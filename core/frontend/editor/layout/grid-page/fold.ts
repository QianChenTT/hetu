import { type Divider, EDITOR, fold, type Key, unfold } from '../grid/index.ts'
import type { Act, Stand } from './shapes.ts'
import { type Boxes, sidesOf } from './divide.ts'
import { drawnNow } from './outcome.ts'
import { titleOf } from './words.ts'

// A window folded to its strip where it stands, or opened from it on the px it had, by a press or a key alone

export function foldAct(stand: Stand, view: Key): Act {
  return { arrangement: fold(drawnNow(stand), view), named: [view], said: `${titleOf(stand.arrangement, stand.views, view)} folded, a press opens it`, focus: view }
}

export function openAct(stand: Stand, view: Key): Act | null {
  if (!stand.arrangement.folded.includes(view)) return null
  return { arrangement: unfold(drawnNow(stand), view), named: [view], said: `${titleOf(stand.arrangement, stand.views, view)} opened`, focus: view }
}

// The window a divider's Enter folds or opens: the one the divider belongs to, else the one beside it that isn't the note. null
// for the note alone
export function besideDivider(divider: Divider, drawn: Boxes): Key | null {
  const { before, after } = sidesOf(divider, drawn)
  const near = divider.owner === 'after' ? [after, before] : [before, after]
  return near.find(key => key !== null && key !== EDITOR) ?? null
}
