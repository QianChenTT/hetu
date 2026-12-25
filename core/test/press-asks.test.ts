import { describe, expect, it } from 'vitest'
import { ANSWER_LOOK_MS, ANSWER_LOOKS, PressAsks } from '../frontend/editor/press-asks.ts'

describe('the page asking main for its last press before it judges a frame', () => {
  // Timers of the test's own, each look run by hand
  function made(onSlow = () => {}) {
    const asked: number[] = []
    let over = 0
    let slow = 0
    const holds = { frame: 'a' as string | null }
    let timers: (() => void)[] = []
    const asks = new PressAsks(ask => void asked.push(ask), () => void over++, () => {
      slow++
      onSlow()
    }, () => holds.frame, (run, ms) => {
      expect(ms).toBe(ANSWER_LOOK_MS)
      timers.push(run)
      return () => {
        timers = timers.filter(each => each !== run)
      }
    })
    const look = (times: number) => {
      for (let i = 0; i < times; i++) timers.splice(0).forEach(run => run())
    }
    return { asks, asked, over: () => over, slow: () => slow, holds, look, timers: () => timers.length }
  }

  it('is over once main answered and every press it pushed by then was heard', () => {
    const { asks, asked, over, timers } = made()
    asks.pressed(3)
    asks.start()
    expect(asked).toEqual([1])
    expect(over()).toBe(0)
    asks.answered({ ask: 1, n: 3 })
    expect(over()).toBe(1)
    expect(timers()).toBe(0)
  })

  it('waits on for a press main pushed and the page didn\'t hear yet, should one come after the answer', () => {
    const { asks, over } = made()
    asks.start()
    asks.answered({ ask: 1, n: 2 })
    asks.pressed(1)
    expect(over()).toBe(0)
    asks.pressed(2)
    expect(over()).toBe(1)
  })

  it('asks once however often it is started, so frames taking turns neither ask again nor put the end off', () => {
    const { asks, asked, over, look } = made()
    for (let turn = 0; turn < 100; turn++) asks.start()
    look(ANSWER_LOOKS - 1)
    asks.start()
    expect(asked).toEqual([1])
    expect(over()).toBe(0)
    look(1)
    expect(over()).toBe(1)
  })

  it('has one ask on its way at a time, a wait that starts meanwhile asking once the older answer came, which decides nothing', () => {
    const { asks, asked, over } = made()
    for (let round = 0; round < 100; round++) {
      asks.start()
      asks.end()
    }
    asks.start()
    expect(asked).toEqual([1])
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(0)
    expect(asked).toEqual([1, 2])
    asks.answered({ ask: 2, n: 0 })
    expect(over()).toBe(1)
  })

  it('is over after ten looks with no answer, a late answer to that ask counting for none in the next wait', () => {
    const { asks, asked, over, look } = made()
    expect(ANSWER_LOOKS * ANSWER_LOOK_MS).toBe(500)
    asks.start()
    look(ANSWER_LOOKS)
    expect(over()).toBe(1)
    asks.start()
    expect(asked).toEqual([1, 2])
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(1)
    asks.answered({ ask: 2, n: 0 })
    expect(over()).toBe(2)
  })

  it('says once a wait that main is late, at the first look with no answer, and waits on', () => {
    const { asks, over, slow, look } = made()
    asks.start()
    expect(asks.late()).toBe(false)
    look(1)
    expect(slow()).toBe(1)
    expect(asks.late()).toBe(true)
    look(3)
    asks.start()
    expect(slow()).toBe(1)
    expect(over()).toBe(0)
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(1)
    expect(asks.late()).toBe(false)
    asks.start()
    asks.answered({ ask: 2, n: 0 })
    look(1)
    expect(slow()).toBe(1)
  })

  it('stops looking once a wait is ended as it is told late', () => {
    const { asks, over, slow, look, timers } = made(() => asks.end())
    asks.start()
    look(1)
    expect(slow()).toBe(1)
    expect(timers()).toBe(0)
    look(ANSWER_LOOKS)
    expect(over()).toBe(0)
  })

  it('asks again when another frame holds focus as main answers, the looks going on as they were, and not when none does', () => {
    const { asks, asked, over, slow, holds, look } = made()
    asks.start()
    holds.frame = 'b'
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(0)
    expect(asked).toEqual([1, 2])
    // A press heard meanwhile says nothing before the new answer
    asks.pressed(1)
    expect(over()).toBe(0)
    look(1)
    expect(slow()).toBe(1)
    asks.answered({ ask: 2, n: 0 })
    expect(over()).toBe(1)
    asks.start()
    holds.frame = null
    asks.answered({ ask: 3, n: 0 })
    expect(over()).toBe(2)
  })

  it('is over after ten looks all the same with another frame holding focus at each answer', () => {
    const { asks, asked, over, holds, look } = made()
    asks.start()
    for (let turn = 1; turn < ANSWER_LOOKS; turn++) {
      holds.frame = `f${turn}`
      asks.answered({ ask: asked.at(-1), n: 0 })
      look(1)
    }
    expect(over()).toBe(0)
    look(1)
    expect(over()).toBe(1)
  })

  it('counts looks and no clock, so a page held for any time after one look still hears the answer waiting in line', () => {
    const { asks, over, look } = made()
    asks.start()
    look(1)
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(1)
  })

  it('takes no answer that isn\'t one, nor any with no ask on its way', () => {
    const { asks, over } = made()
    asks.answered({ ask: 1, n: 0 })
    asks.start()
    for (const told of [null, 1, {}, { ask: 1 }, { ask: '1', n: 0 }, { ask: 1, n: '0' }, { ask: 2, n: 0 }]) asks.answered(told)
    expect(over()).toBe(0)
    asks.end()
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(0)
  })
})
