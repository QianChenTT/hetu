// @vitest-environment happy-dom
import { everyLineKey } from './hidden-view.ts'

// The editor's keys that change lines as Windows binds them, beside text a plugin hides (EP-19.32)

everyLineKey('win', ['Shift-Tab', 'Tab', 'Alt-ArrowUp', 'Shift-Alt-ArrowUp', 'Alt-ArrowDown', 'Shift-Alt-ArrowDown', 'Mod-Enter', 'Mod-[', 'Mod-]', 'Shift-Mod-k', 'Mod-/', 'Alt-A'])
