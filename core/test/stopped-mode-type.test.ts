import { expectTypeOf, it } from 'vitest'
import type { StoppedMode } from '../api/actions.ts'

// Read by the typecheck. A mode nothing enters is a page and a guard nobody can check (EP-29.15)
it('stops for a control that failed and for nothing else', () => {
  expectTypeOf<StoppedMode['why']>().toEqualTypeOf<'failed' | 'start-failed'>()
})
