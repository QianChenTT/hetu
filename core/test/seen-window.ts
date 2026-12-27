import { EventEmitter } from 'node:events'
import type { DrawnWord } from '../api/actions.ts'
import type { Caller } from '../api/envelope.ts'
import { TrustedWindow, type TrustedLike } from '../backend/runtime/trusted.ts'
import { handClock } from './hand-clock.ts'

// The trusted window over fake BrowserWindows, with a page that says its word and a person's input, on a clock moved by
// hand

export const trustedCaller: Caller = { kind: 'window', role: 'trusted', n: 1 }

// A BrowserWindow as the trusted window uses it
export class FakeWindow extends EventEmitter {
  readonly webContents = new EventEmitter()
  destroyed = false
  focused = 0

  focus(): void {
    this.focused++
    this.emit('focus')
  }

  isDestroyed(): boolean {
    return this.destroyed
  }

  close(): void {
    this.destroyed = true
    this.emit('closed')
  }
}

export const key = (type: 'keyDown' | 'keyUp', code: string, isAutoRepeat = false) =>
  ({ type, code, key: code === 'Space' ? ' ' : code.replace('Numpad', ''), isAutoRepeat })
export const mouse = (type: string, button: 'left' | 'right' | 'middle' = 'left') => ({ type, button })
export const inputEvent = () => ({ prevented: false, preventDefault() { this.prevented = true } })

export function seenWindow(quitting: () => boolean = () => false) {
  const time = handClock()
  const windows: FakeWindow[] = []
  const told: number[] = []
  const window = new TrustedWindow({
    open: () => {
      const one = new FakeWindow()
      windows.push(one)
      return one as unknown as TrustedLike
    },
    quitting, showing: () => told.push(time.clock()), clock: time.clock, later: time.later,
  })
  const drew = (word: Partial<DrawnWord>) => window.drew(trustedCaller, { showing: 0, draw: 1, request: 'a', painted: true, ...word })
  // The page's way: a word naming a showing it doesn't know, whose answer names the one main is at, then the word again
  const say = (word: Partial<DrawnWord> = {}) => drew({ ...word, showing: drew({ ...word, showing: 0 }).showing })
  // The window opened, shown and in focus
  const open = () => {
    window.show()
    windows.at(-1)!.emit('show')
    windows.at(-1)!.emit('focus')
  }
  const sendMouse = (type: string, button?: 'left' | 'right' | 'middle') => void windows.at(-1)!.webContents.emit('before-mouse-event', inputEvent(), mouse(type, button))
  const sendKey = (type: 'keyDown' | 'keyUp', code: string, repeat?: boolean) => void windows.at(-1)!.webContents.emit('before-input-event', inputEvent(), key(type, code, repeat))
  const click = () => {
    sendMouse('mouseDown')
    sendMouse('mouseUp')
  }
  return { ...time, window, windows, told, drew, say, open, sendMouse, sendKey, click, take: () => window.takePress(trustedCaller) }
}
