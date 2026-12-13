import { readFileSync } from 'node:fs'
import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { WindowButtons, WindowControls, WindowState, type BarLink } from '../frontend/lib/window-bar.tsx'

// The window's own Minimize, Maximize and Close (D-904), drawn to markup with no DOM. A press in a window and what main
// does with it are end to end in window.test.ts

function made(drawn = true) {
  const called: [string, unknown][] = []
  const heard = new Map<string, (event: { maximized?: unknown }) => void>()
  const link: BarLink = { call: (action, args) => void called.push([action, args]), on: (topic, then) => void heard.set(topic, then) }
  const state = new WindowState(link, drawn)
  return { called, heard, state, told: (event: { maximized?: unknown }) => heard.get('core.window')!(event) }
}

type Drawn = ReactElement<{ onClick?: () => void, children?: ReactNode }>
const buttons = (node: ReactNode): Drawn[] => {
  if (!isValidElement<{ children?: ReactNode }>(node)) return []
  const below = [node.props.children].flat().flatMap(buttons)
  return node.type === 'button' ? [node as Drawn, ...below] : below
}

describe('the window\'s own bar', () => {
  it('draws Minimize, Maximize and Close in that order, as a group named Window', () => {
    const { state } = made()
    expect(renderToStaticMarkup(<WindowControls state={state} />)).toBe(
      '<span class="window-controls" role="group" aria-label="Window">'
      + '<button type="button" data-hetu="window-minimize">Minimize</button>'
      + '<button type="button" data-hetu="window-maximize" class="window-size">Maximize</button>'
      + '<button type="button" data-hetu="window-close">Close</button></span>',
    )
  })

  it('listens on core.window as it is made and asks the core for app.minimize, app.maximize and app.close, with no args', () => {
    const { called, heard, state } = made()
    expect([...heard.keys()]).toEqual(['core.window'])
    expect(called).toEqual([['events.subscribe', { topics: ['core.window'] }]])
    for (const button of buttons(WindowButtons({ state, maximized: false }))) button.props.onClick?.()
    expect(called.slice(1)).toEqual([['app.minimize', undefined], ['app.maximize', undefined], ['app.close', undefined]])
  })

  it('says Restore while core.window says maximized and Maximize again once it says not, ignoring what isn\'t a yes or no', () => {
    const { state, told } = made()
    const heard: boolean[] = []
    state.subscribe(() => heard.push(state.snapshot()))
    told({ maximized: true })
    expect(renderToStaticMarkup(<WindowControls state={state} />)).toContain('class="window-size">Restore</button>')
    told({ maximized: true })
    told({})
    told({ maximized: 'false' })
    expect(state.snapshot()).toBe(true)
    told({ maximized: false })
    expect(renderToStaticMarkup(<WindowControls state={state} />)).toContain('class="window-size">Maximize</button>')
    expect(heard).toEqual([true, false])
  })

  it('subscribes again on a word with no maximized, as the bus\'s drop of core.window is, so main says it once more', () => {
    const { called, state, told } = made()
    told({ maximized: true })
    told({})
    expect(called).toEqual([['events.subscribe', { topics: ['core.window'] }], ['events.subscribe', { topics: ['core.window'] }]])
    // What it said before the drop stands until main's word comes back
    expect(state.snapshot()).toBe(true)
    told({ maximized: false })
    expect(state.snapshot()).toBe(false)
    expect(called).toHaveLength(2)
  })

  it('draws nothing where the system keeps its own buttons, as macOS does, and asks nothing', () => {
    const { called, heard, state } = made(false)
    expect(renderToStaticMarkup(<WindowControls state={state} />)).toBe('')
    expect(called).toEqual([])
    expect(heard.size).toBe(0)
  })
})

describe('the sheets', () => {
  it('drag the editor window from its bar\'s title and empty part and never from what is pressed there', () => {
    const css = readFileSync(new URL('../frontend/editor/shell.css', import.meta.url), 'utf8')
    expect(css).toMatch(/#bar \{ -webkit-app-region: drag; \}/)
    expect(css).toMatch(/#bar :is\(button, input, a\) \{ -webkit-app-region: no-drag; \}/)
    expect(css).toMatch(/\.window-controls \.window-size \{ min-width: 12ch; \}/)
  })

  it('keep the views menu off the bar, however many rows the bar wraps to, while 160px fit under it, and out of its drag', () => {
    const css = readFileSync(new URL('../frontend/editor/shell.css', import.meta.url), 'utf8')
    const menu = /#menu \{([^}]*)\}/.exec(css)![1]!
    expect(menu).toMatch(/top: max\(min\(anchor\(bottom\), max\(13px, 100vh - 173px\)\), /)
    expect(menu).toMatch(/-webkit-app-region: no-drag;/)
  })

  it('drag the trusted window from its strip at the top and never from a button there', () => {
    const css = readFileSync(new URL('../frontend/trusted/trusted.css', import.meta.url), 'utf8')
    expect(css).toMatch(/header\.swap \{[^}]*-webkit-app-region: drag;/)
    expect(css).toMatch(/header\.swap button \{ -webkit-app-region: no-drag; \}/)
    expect(css).toMatch(/\.window-controls \.window-size \{ min-width: 12ch; \}/)
  })

  it('keep the trusted strip\'s buttons at its right end once it wraps, and a late request\'s line under the whole strip', () => {
    const css = readFileSync(new URL('../frontend/trusted/trusted.css', import.meta.url), 'utf8')
    expect(css).toMatch(/#window-bar \{ margin-left: auto; \}/)
    expect(css).not.toMatch(/\.window-controls \{[^}]*margin-left/)
    expect(css).toMatch(/\.late \{[^}]*top: var\(--head, var\(--R\)\);/)
  })
})
