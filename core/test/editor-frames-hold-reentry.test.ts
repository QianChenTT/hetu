import { describe, expect, it } from 'vitest'
import { OPEN_HOLD_MS, OpenHold } from '../api/ui-limits.ts'

// An open's end can ask the hold again while the hold is ending what waited past its hold: no open is skipped and none
// runs twice, and an open whose frame went in the middle does not run

describe('an end that comes back into the hold while it ends what is overdue', () => {
  // Three frames' opens waiting, then the clock moved past their hold with no timer run, as on a page busy that long
  function overdue(onFirst: (hold: OpenHold, ran: string[]) => void) {
    let now = 0
    const ran: string[] = []
    const hold = new OpenHold(() => now, () => () => {})
    const ask = (name: string, run: () => void = () => {}) => hold.open('kanban', `${name}-frame`, (human, waited) => {
      ran.push(`${name} ${human ? 'human' : 'background'}${waited ? ' waited' : ''}`)
      run()
    })
    ask('a', () => onFirst(hold, ran))
    ask('b')
    ask('c')
    now = OPEN_HOLD_MS + 10
    return { hold, ran, ask }
  }

  it('ends each overdue open once when its end asks a new open', () => {
    const { hold, ran } = overdue((hold, ran) => hold.open('board', 'late-frame', () => void ran.push('late')))
    hold.pressed('other')
    expect(ran.filter(each => each !== 'late')).toEqual(['a background waited', 'b background waited', 'c background waited'])
    expect(ran.filter(each => each === 'late')).toHaveLength(0)
    hold.pressed('board')
    expect(ran.at(-1)).toBe('late')
  })

  it('ends each overdue open once when its end presses', () => {
    const { hold, ran } = overdue(hold => hold.pressed('board'))
    hold.released('other')
    expect(ran).toEqual(['a background waited', 'b background waited', 'c background waited'])
  })

  it('ends no open whose frame its end dropped, and each other once', () => {
    const { hold, ran } = overdue(hold => hold.drop('b-frame'))
    hold.pressed('other')
    expect(ran).toEqual(['a background waited', 'c background waited'])
    hold.pressed('kanban')
    expect(ran).toEqual(['a background waited', 'c background waited'])
  })
})
