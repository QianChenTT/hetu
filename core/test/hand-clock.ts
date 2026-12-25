// A clock and its timers, moved by hand. A timer runs at its time as pass goes by it. In a stall none runs, and each one
// due runs once as the stall ends, as a main or a page kept busy gets to them
export function handClock() {
  let now = 0
  let timers: { act: () => void, at: number }[] = []
  const runTo = (ms: number) => {
    for (;;) {
      const next = timers.filter(timer => timer.at <= ms).sort((a, b) => a.at - b.at)[0]
      if (next === undefined) break
      timers = timers.filter(timer => timer !== next)
      now = Math.max(now, next.at)
      next.act()
    }
    now = Math.max(now, ms)
  }
  return {
    clock: () => now,
    later: (act: () => void, ms: number) => {
      const timer = { act, at: now + ms }
      timers.push(timer)
      return () => { timers = timers.filter(one => one !== timer) }
    },
    pass: (ms: number) => runTo(now + ms),
    // read is what waited in line and is read before any timer gets its turn
    stall: (ms: number, read: () => void = () => {}) => {
      now += ms
      read()
      runTo(now)
    },
    waiting: () => timers.length,
  }
}
