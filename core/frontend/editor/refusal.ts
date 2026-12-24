import type { RefusalCode } from '../../api/envelope.ts'

// What the drawer's half of a call throws, answered to the plugin as the code
export class Refusal {
  readonly code: RefusalCode

  constructor(code: RefusalCode) {
    this.code = code
  }
}
