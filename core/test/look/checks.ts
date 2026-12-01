import { V1, V11, V12, V2, V3, V4, V5 } from './drawn.ts'
import type { Check } from './layout.ts'
import { V10, V13, V7 } from './placed.ts'

// The design profile's checks that a script can make, by their ids there. Two limits, left to the eye:
// - V5 reads nearness and not structure, so any word in a hue within a row of it counts as its word
// - What hover, focus, press and disabled look like isn't read, only a page as it stands
export const checks = { V1, V2, V3, V4, V5, V7, V10, V11, V12, V13 } satisfies Record<string, Check>
