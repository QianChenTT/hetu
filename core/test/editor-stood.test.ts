// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { lay, showWaiting } from '../frontend/editor/lay.ts'

// A view that waits, stood scaled in the queue. The browser takes focus from what turned inert only as it draws next, and the page
// may move it on or not, so standing it takes focus itself

const BOX = { left: 10, top: 20, width: 60, height: 80 }

describe('a view stood to wait', () => {
  let view: HTMLElement
  let box: HTMLInputElement
  beforeEach(() => {
    view = document.createElement('div')
    box = document.createElement('input')
    view.append(box)
    const other = document.createElement('button')
    document.body.replaceChildren(view, other)
    lay(view, { left: 0, top: 0, width: 300, height: 400 })
  })

  it('is inert and holds no focus at once, and gives up both marks as it is laid again', () => {
    box.focus()
    expect(document.activeElement).toBe(box)
    expect(showWaiting(view, BOX, 1)).toBe(true)
    expect([view.inert, document.activeElement === document.body]).toEqual([true, true])
    lay(view, { left: 0, top: 0, width: 300, height: 400 })
    expect([view.inert, view.style.transform, view.classList.contains('grid-stood')]).toEqual([false, '', false])
  })

  it('leaves focus elsewhere where it is, and stands nothing never laid', () => {
    const other = document.querySelector('button')!
    other.focus()
    showWaiting(view, BOX, 1)
    expect(document.activeElement).toBe(other)
    expect(showWaiting(document.createElement('div'), BOX, 1)).toBe(false)
  })
})
