import { describe, expect, it } from 'vitest'
import { EDIT_MS_PER_SECOND, MARKS_PER_SECOND, READ_CHARS_PER_SECOND } from '../api/editor.ts'
import type { Refusal } from '../frontend/editor/refusal.ts'
import { Answers, NODES_PER_SECOND, Spent } from '../frontend/editor/spent.ts'

// The code a call is refused with, null for one that is taken
function refusal(run: () => unknown): string | null {
  try {
    run()
    return null
  } catch (err) {
    return (err as Refusal).code
  }
}

// Each budget stands alone: the time edits take and what draws, marks and reads take say nothing of each other
describe("a plugin's second", () => {
  function second() {
    const clock = { now: 0 }
    const spent = new Spent(() => clock.now)
    const edit = (ms: number, answers = false) => spent.edit(answers, () => void (clock.now += ms))
    return { clock, spent, edit }
  }

  it('takes edits once the draws spent their nodes, the marks theirs and the reads theirs', () => {
    const { spent, edit } = second()
    spent.take(MARKS_PER_SECOND, READ_CHARS_PER_SECOND)
    spent.drew(NODES_PER_SECOND + 1)
    expect(refusal(() => spent.take(0, 0))).toBe('throttled')
    expect(refusal(() => edit(1))).toBe(null)
  })

  it('takes draws, marks and reads once the edits spent their time', () => {
    const { spent, edit } = second()
    edit(EDIT_MS_PER_SECOND)
    expect(refusal(() => edit(1))).toBe('throttled')
    expect(refusal(() => spent.mayDraw(1))).toBe(null)
    expect(refusal(() => spent.take(1, 1))).toBe(null)
  })

  it('charges an answer that comes first in a new second to that second', () => {
    const { clock, edit } = second()
    clock.now = 1000
    edit(EDIT_MS_PER_SECOND, true)
    expect(refusal(() => edit(1))).toBe('throttled')
  })
})

describe('the answers a plugin may give', () => {
  it('are those to the human\'s newest two acts, so none are kept to be given at once', () => {
    const answers = new Answers(() => 0, 1000)
    for (let version = 1; version <= 5; version++) answers.acted('n1', version)
    expect([1, 2, 3, 4, 5, 5].map(version => answers.take('n1', version))).toEqual([false, false, false, true, true, false])
  })
})
