import { afterEach, beforeEach, vi } from 'vitest'

// Called in a describe or at the top of a file, follows the hashes of the draft keys through its tests: those under way
// and how many began. They run on another thread, so on a slow machine one can outlast any count of turns. What it returns
// waits until every step under way ended: the turns go by with no hash under way and none begun. Not keepAll, which would
// write each tab's text again
export function hashesSettled(): () => Promise<void> {
  const hashing = new Set<Promise<unknown>>()
  let begun = 0
  beforeEach(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    vi.spyOn(crypto.subtle, 'digest').mockImplementation((...args) => {
      const hash = digest(...args)
      begun++
      hashing.add(hash)
      return hash.finally(() => hashing.delete(hash))
    })
  })
  afterEach(() => {
    vi.mocked(crypto.subtle.digest).mockRestore()
  })
  return async () => {
    for (let before = -1; before !== begun;) {
      before = begun
      await Promise.all(hashing)
      for (let turn = 0; turn < 20; turn++) await new Promise(resolve => setImmediate(resolve))
    }
  }
}
