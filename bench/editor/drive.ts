// The steps of a state, done on the page's own DOM as a person would: a note scrolled, text typed, a key
import { loaded, tell } from './fake-core.ts'
import type { Step } from './states.ts'

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

function textOf(element: Element): string {
  return element.textContent?.trim() ?? ''
}

async function find(look: () => HTMLElement | null, what: string): Promise<HTMLElement | null> {
  for (let tries = 0; tries < 40; tries++) {
    const found = look()
    if (found !== null) return found
    await wait(100)
  }
  console.warn(`bench: nothing to ${what}`)
  return null
}

const current = () => document.querySelector<HTMLElement>('.cm-editor:not([hidden])') ?? null

export async function drive(steps: Step[]): Promise<void> {
  for (const step of steps) {
    await wait(300)
    if ('wait' in step) await wait(step.wait)
    else if ('scroll' in step) {
      const scroller = await find(() => document.querySelector<HTMLElement>('.cm-editor:not([hidden]) .cm-scroller'), 'scroll')
      if (scroller !== null) scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) * step.scroll
    } else if ('type' in step) {
      const editor = await find(() => current()?.querySelector<HTMLElement>('.cm-content') ?? null, 'type in')
      editor?.focus()
      // At the end of the note, where a person adds to it, so the start of a note with frontmatter is left whole
      if (editor !== undefined && editor !== null) {
        const range = document.createRange()
        // Into the last line, which CodeMirror reads as the caret of a person typing
        const lines = editor.querySelectorAll('.cm-line')
        range.selectNodeContents(lines[lines.length - 1] ?? editor)
        range.collapse(false)
        const selection = window.getSelection()
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
      document.execCommand('insertText', false, step.type)
    } else if ('key' in step) {
      // Mod is Cmd on macOS and Ctrl elsewhere, as the page reads it
      const mac = /Mac/.test(navigator.userAgent)
      window.dispatchEvent(new KeyboardEvent('keydown', { key: step.key.slice(4), ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true }))
    } else if ('outside' in step) {
      const core = await loaded
      tell(core, [core.outside(step.outside.path, step.outside.text)])
    } else if ('press' in step) {
      const button = await find(() => [...document.querySelectorAll<HTMLElement>('button')].find(each => textOf(each).startsWith(step.press)) ?? null, `press ${step.press}`)
      button?.click()
    }
  }
}
