import { afterEach, describe, expect, it, vi } from 'vitest'
import { useUpActivation } from '../frontend/lib/user-activation.ts'

describe('using up the activation', () => {
  afterEach(() => vi.unstubAllGlobals())
  const posting = (postMessage: (...given: unknown[]) => void) => {
    vi.stubGlobal('location', { origin: 'hetu://editor' })
    vi.stubGlobal('window', { postMessage })
  }

  it('hands a fullscreen on to the page itself and to no other origin, with nothing in the message', () => {
    const sent: unknown[][] = []
    posting((...given) => void sent.push(given))
    useUpActivation()
    expect(sent).toEqual([[null, { targetOrigin: 'hetu://editor', delegate: 'fullscreen' }]])
  })

  it('does nothing with no activation left, which the browser throws on', () => {
    posting(() => { throw new DOMException('no activation', 'NotAllowedError') })
    expect(useUpActivation).not.toThrow()
  })

  it('throws on anything else', () => {
    posting(() => { throw new DOMException('no such origin', 'SyntaxError') })
    expect(useUpActivation).toThrow('no such origin')
  })
})
