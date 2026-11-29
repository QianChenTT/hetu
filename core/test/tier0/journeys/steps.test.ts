import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import type { Instance } from '../instance.ts'
import { rowOf, typeInView } from './steps.ts'

// An editor window whose views are drawn in frames or from trees, and an instance telling how it was driven
function made(framed: boolean, dropped: number[] = []) {
  const url = 'hetu://search.views/1/search.html'
  const told: string[] = []
  const at = (path: string): object => ({
    path, count: async () => (framed ? 1 : 0), contentFrame: () => at(`${path} (its document)`),
    locator: (inside: string) => at(`${path} ${inside}`), evaluate: async () => url,
  })
  const editor = { locator: (selector: string) => at(selector) } as unknown as Page
  const instance = {
    click: async (target: { path: string }) => void told.push(`click ${target.path}`),
    keys: async (_page: Page, text: string) => void told.push(`keys ${text}`),
    frameKeys: async (text: string) => {
      told.push(`frameKeys ${text}`)
      return dropped
    },
    focus: async () => ({ main: [{ url: 'hetu://editor/', focused: true, focusedFrame: url }], pages: [] }),
  } as unknown as Instance
  return { editor, instance, told }
}

describe('steps in a view drawn from a tree or in a frame', () => {
  it('types into a tree\'s field through the page and into a frame\'s through its frame', async () => {
    const tree = made(false)
    await typeInView(tree.instance, tree.editor, 'search', 'word')
    expect(tree.told).toEqual(['click div[data-hetu-view][data-hetu-owner="search"] input', 'keys word'])
    const frame = made(true)
    await typeInView(frame.instance, frame.editor, 'search', 'word')
    expect(frame.told).toEqual(['click iframe[data-hetu-view][data-hetu-owner="search"] (its document) body input', 'frameKeys word'])
  })

  it('fails on a key dropped before the frame', async () => {
    const frame = made(true, [0])
    await expect(typeInView(frame.instance, frame.editor, 'search', 'word')).rejects.toThrow('keys dropped before search\'s frame')
  })

  it('finds a note\'s row in either', async () => {
    const path = async (framed: boolean) => (await rowOf(made(framed).editor, 'links', 'a.md') as unknown as { path: string }).path
    expect(await path(false)).toBe('div[data-hetu-view][data-hetu-owner="links"] [data-hetu-note-path="a.md"]')
    expect(await path(true)).toBe('iframe[data-hetu-view][data-hetu-owner="links"] (its document) body [data-hetu-note="a.md"]')
  })
})
