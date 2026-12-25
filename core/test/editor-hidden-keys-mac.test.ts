// @vitest-environment happy-dom
import { everyMotion } from './hidden-view.ts'

// The editor's keys as macOS binds them, beside lines hidden whole

everyMotion('mac', ['ArrowRight', 'ArrowLeft', 'Alt-ArrowRight', 'Alt-ArrowLeft', 'Shift-Alt-ArrowRight', 'Ctrl-f', 'Ctrl-b', 'Cmd-ArrowDown', 'Cmd-ArrowUp'])
