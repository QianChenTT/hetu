import { describe, expect, it } from 'vitest'
import { openedOf } from '../frontend/editor/layout/grid-page/queue-layout.ts'

// The names over the queue's cards: an owner id is never cut, a title only once it has had what its row can give, and no name
// reaches its neighbour's. A word measured as 7.2 px a character
const measure = (words: string) => Math.ceil(words.length * 7.2)
const card = { width: 170, height: 420 }
const names = [['Files', 'file-explorer'], ['Search', ''], ['History', 'note-history'], ['Hidden marks', 'hidden-marks'], ['A title far longer than any card is wide', 'links']]
  .map(([title, owner]) => ({ title: title!, owner: owner!, more: 0 }))
const open = (shapes: number, width: number) => openedOf(names.slice(0, shapes).map(() => card), { width, height: 700 }, { names: names.slice(0, shapes), measure })

describe('a card’s column', () => {
  it('is as wide as the wider of the card and the owner id', () => {
    const { boxes, labels } = open(4, 900)
    labels.forEach((label, i) => {
      expect(label.width).toBeGreaterThanOrEqual(boxes[i]!.width)
      expect(label.width).toBeGreaterThanOrEqual(measure(names[i]!.owner))
    })
  })

  it('puts the owner under the title when both don’t fit on one line', () => {
    const { labels } = open(4, 900)
    expect(labels.map(label => label.two)).toEqual([true, false, true, true])
  })

  it('keeps every name clear of its neighbour’s and in the room', () => {
    for (const width of [700, 900, 1280]) {
      const { boxes, labels } = open(5, width)
      boxes.forEach((box, i) => {
        const [right, top] = [box.x + labels[i]!.width, box.y - (labels[i]!.two ? 44 : 24)]
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(right).toBeLessThanOrEqual(width)
        boxes.forEach((other, at) => {
          if (at === i) return
          const over = other.x < right && other.x + labels[at]!.width > box.x && other.y - (labels[at]!.two ? 44 : 24) < box.y + box.height && other.y + other.height > top
          expect(over, `${i} over ${at} at ${width}`).toBe(false)
        })
      })
    }
  })

  it('gives a title that would be cut what its row has left', () => {
    const { labels } = open(5, 1400)
    expect(labels[4]!.width).toBeGreaterThanOrEqual(measure(names[4]!.title))
  })
})
