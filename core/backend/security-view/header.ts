import type { Change, ChangeEffect } from '../../api/changes.ts'
import type { Caller } from '../../api/envelope.ts'

// What the security view provides: it sits in the path of every security change a window asks for and decides whether
// the change waits for the trusted window's Confirm and whether what was typed for that Confirm is right. Definitions
// only, security-view.ts implements them. The plugins manager keeps the queue, the check of the Confirm's own press, the
// stale check, record-before-apply and applying

// What a change a window asked for comes to: applies at once with its record after, its record lands first and then
// it applies, or it waits for the Confirm
export type Asked = 'apply' | 'land' | 'hold'

// Whether a Confirm counts: yes, or the word typed doesn't match
export type Confirmed = 'ok' | 'invalid'

export type SecurityView = {
  // effect is the core's reading of the change's structure. confirmOff is the human's knob, which skips the second
  // click for a change the trusted window itself asks for
  asked(change: Change, effect: ChangeEffect, from: Caller, confirmOff: boolean): Asked
  confirms(change: Change, typed: string | undefined): Confirmed
  // The word the human types before the Confirm counts, null for none
  mustType(change: Change): string | null
}
