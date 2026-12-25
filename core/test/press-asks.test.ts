import { describe, expect, it } from 'vitest'
import { ANSWER_LOOK_MS, ANSWER_LOOKS, PressAsks } from '../frontend/editor/press-asks.ts'

describe('the page asking main for its last press before it judges a frame', () => {
  // Timers of the test's own, each look run by hand. over names the frames judged each time, with a dot once none waits
  function made(onSlow = () => {}) {
    const asked: number[] = []
    const over: string[] = []
    let slow = 0
    const holds = { frame: null as string | null }
    let timers: (() => void)[] = []
    const asks = new PressAsks(ask => void asked.push(ask), (due, last) => void over.push(due.join(' ') + (last ? '.' : '')), () => {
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
    return { asks, asked, over: () => over.length, judged: over, slow: () => slow, holds, look, timers: () => timers.length }
  }

  it('is over once main answered and every press it pushed by then was heard', () => {
    const { asks, asked, over, timers } = made()
    asks.pressed(3)
    asks.start('a')
    expect(asked).toEqual([1])
    expect(over()).toBe(0)
    asks.answered({ ask: 1, n: 3 })
    expect(over()).toBe(1)
    expect(timers()).toBe(0)
  })

  it('waits on for a press main pushed and the page didn\'t hear yet, should one come after the answer', () => {
    const { asks, over } = made()
    asks.start('a')
    asks.answered({ ask: 1, n: 2 })
    asks.pressed(1)
    expect(over()).toBe(0)
    asks.pressed(2)
    expect(over()).toBe(1)
  })

  it('asks once however often it is started, so frames taking turns neither ask again nor put the end off', () => {
    const { asks, asked, over, look } = made()
    for (let turn = 0; turn < 100; turn++) asks.start('a')
    look(ANSWER_LOOKS - 1)
    asks.start('a')
    expect(asked).toEqual([1])
    expect(over()).toBe(0)
    look(1)
    expect(over()).toBe(1)
  })

  it('has one ask on its way at a time, a wait that starts meanwhile asking once the older answer came, which decides nothing', () => {
    const { asks, asked, over } = made()
    for (let round = 0; round < 100; round++) {
      asks.start('a')
      asks.end()
    }
    asks.start('a')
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
    asks.start('a')
    look(ANSWER_LOOKS)
    expect(over()).toBe(1)
    asks.start('a')
    expect(asked).toEqual([1, 2])
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(1)
    asks.answered({ ask: 2, n: 0 })
    expect(over()).toBe(2)
  })

  it('says once a wait that main is late, at the first look with no answer, and waits on', () => {
    const { asks, over, slow, look } = made()
    asks.start('a')
    expect(asks.late()).toBe(false)
    look(1)
    expect(slow()).toBe(1)
    expect(asks.late()).toBe(true)
    look(3)
    asks.start('a')
    expect(slow()).toBe(1)
    expect(over()).toBe(0)
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(1)
    expect(asks.late()).toBe(false)
    asks.start('a')
    asks.answered({ ask: 2, n: 0 })
    look(1)
    expect(slow()).toBe(1)
  })

  it('stops looking once a wait is ended as it is told late', () => {
    const { asks, over, slow, look, timers } = made(() => asks.end())
    asks.start('a')
    look(1)
    expect(slow()).toBe(1)
    expect(timers()).toBe(0)
    look(ANSWER_LOOKS)
    expect(over()).toBe(0)
  })

  it('judges a frame by an ask made after it took focus, never by the answer to an older one, and asks again for it once that came', () => {
    const { asks, asked, judged, slow, look } = made()
    asks.start('a')
    asks.start('b')
    expect(asked).toEqual([1])
    asks.answered({ ask: 1, n: 0 })
    expect(judged).toEqual(['a'])
    expect(asked).toEqual([1, 2])
    // A press heard meanwhile says nothing of it before the new answer
    asks.pressed(1)
    expect(judged).toEqual(['a'])
    look(1)
    expect(slow()).toBe(1)
    asks.answered({ ask: 2, n: 1 })
    expect(judged).toEqual(['a', 'b.'])
  })

  it('takes the answer to an ask of an earlier wait for no frame of this one, with a press heard or not', () => {
    const { asks, asked, judged } = made()
    asks.start('a')
    asks.end()
    asks.start('b')
    asks.pressed(5)
    asks.answered({ ask: 1, n: 0 })
    expect(judged).toEqual([])
    expect(asked).toEqual([1, 2])
    asks.answered({ ask: 2, n: 5 })
    expect(judged).toEqual(['b.'])
  })

  it('counts main as silent about each frame ten looks after it took focus, another taking focus at each look putting none off', () => {
    const { asks, judged, look } = made()
    asks.start('f0')
    for (let turn = 1; turn < ANSWER_LOOKS; turn++) {
      look(1)
      asks.start(`f${turn}`)
      asks.start('f0')
    }
    expect(judged).toEqual([])
    look(1)
    expect(judged).toEqual(['f0'])
    look(ANSWER_LOOKS - 1)
    expect(judged).toEqual(Array.from({ length: ANSWER_LOOKS }, (_, at) => `f${at}${at === ANSWER_LOOKS - 1 ? '.' : ''}`))
  })

  it('asks afresh for the frames still waiting once main was silent about the older ask, whose late answer counts for none', () => {
    const { asks, asked, judged, look } = made()
    asks.start('a')
    look(1)
    asks.start('b')
    look(ANSWER_LOOKS - 1)
    expect(judged).toEqual(['a'])
    expect(asked).toEqual([1, 2])
    asks.answered({ ask: 1, n: 0 })
    expect(judged).toEqual(['a'])
    asks.answered({ ask: 2, n: 0 })
    expect(judged).toEqual(['a', 'b.'])
  })

  it('asks again after ten looks once an answer to an ask of an earlier wait never came', () => {
    const { asks, asked, judged, look } = made()
    asks.start('a')
    asks.end()
    asks.start('b')
    look(ANSWER_LOOKS)
    expect(judged).toEqual(['b.'])
    asks.start('b')
    expect(asked).toEqual([1, 2])
    asks.answered({ ask: 2, n: 0 })
    expect(judged).toEqual(['b.', 'b.'])
  })

  it('waits no more for a frame told while others wait, and afresh for it in the next wait however this one ended', () => {
    const { asks, asked, judged } = made()
    asks.start('a')
    asks.start('b')
    asks.answered({ ask: 1, n: 0 })
    asks.told('a')
    asks.start('a')
    expect(asked).toEqual([1, 2])
    asks.end()
    asks.told('a')
    asks.start('a')
    asks.answered({ ask: 2, n: 0 })
    asks.answered({ ask: 3, n: 0 })
    expect(judged).toEqual(['a', 'a.'])
  })

  it('never ends while another frame holds focus unasked, which joins with the looks going on, told in it or not', () => {
    const { asks, asked, judged, slow, holds, look, timers } = made()
    asks.start('a')
    holds.frame = 'b'
    asks.answered({ ask: 1, n: 0 })
    expect(judged).toEqual(['a'])
    expect(asked).toEqual([1, 2])
    look(1)
    expect(slow()).toBe(1)
    asks.told('a')
    holds.frame = 'a'
    asks.answered({ ask: 2, n: 0 })
    expect(judged).toEqual(['a', 'b'])
    expect(asks.late()).toBe(true)
    // Silent about the last of them with another holding focus, the looks go on
    holds.frame = 'b'
    look(ANSWER_LOOKS)
    expect(judged).toEqual(['a', 'b', 'a'])
    expect(timers()).toBe(1)
    holds.frame = null
    look(ANSWER_LOOKS)
    expect(judged).toEqual(['a', 'b', 'a', 'b.'])
    expect(timers()).toBe(0)
  })

  it('waits no longer for a frame let in, the others waiting on, and is over with the last of them', () => {
    const { asks, judged, timers } = made()
    asks.start('a')
    asks.start('b')
    asks.letIn('a')
    asks.letIn('c')
    expect(judged).toEqual([''])
    asks.letIn('b')
    expect(judged).toEqual(['', '.'])
    expect(timers()).toBe(0)
  })

  it('counts looks and no clock, so a page held for any time after one look still hears the answer waiting in line', () => {
    const { asks, over, look } = made()
    asks.start('a')
    look(1)
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(1)
  })

  it('takes no answer that isn\'t one, nor any with no ask on its way', () => {
    const { asks, over } = made()
    asks.answered({ ask: 1, n: 0 })
    asks.start('a')
    for (const told of [null, 1, {}, { ask: 1 }, { ask: '1', n: 0 }, { ask: 1, n: '0' }, { ask: 2, n: 0 }]) asks.answered(told)
    expect(over()).toBe(0)
    asks.end()
    asks.answered({ ask: 1, n: 0 })
    expect(over()).toBe(0)
  })
})
