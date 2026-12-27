import type { Theme } from '../frame.ts'

// A view's frame as a test plays it. post sends data as @hetu/sdk/frame does, false when hetu's drawer would drop it.
// received is what the worker posted, oldest first, as the frame reads it. theme and onTheme are the theme as the
// frame's SDK reads it, the one changeTheme last set
export type FakeFrame = {
  post(data: unknown): boolean
  readonly received: readonly unknown[]
  theme(): Theme
  onTheme(handler: (theme: Theme) => void): void
  // The human pressed in the frame, or pressed Enter in it, so one open from the plugin's frames within
  // OPEN_GRACE_MS is theirs. The frame holds focus from then until a press anywhere else
  pressed(): void
  // Enter went down with focus where it is: a press as pressed is when this frame holds focus from a press, else
  // nothing, as hetu's drawer counts Enter only in the frame it let focus into. False when it counted nothing
  keyed(): boolean
  // The human let go of the press, which counts it from then, as for a long press
  released(): void
  // The frame's open as @hetu/sdk/frame's: the human's after pressed, or on a pressed, keyed or released within
  // OPEN_HOLD_MS after it, else the plugin's own in the background once that ran out. The wait runs on setTimeout, and a
  // Date moved past it ends it at the next press, release or open. Answers the note's instance, null while the open
  // waits or when nothing opened
  open(path: string): string | null
  // A token for dragging the note out of the frame as @hetu/sdk/frame's dragToken, null when the plugin's luoshu.read
  // doesn't reach it
  dragToken(path: string): string | null
}
