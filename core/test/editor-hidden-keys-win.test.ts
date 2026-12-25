// @vitest-environment happy-dom
import { everyMotion } from './hidden-view.ts'

// The editor's keys as Windows binds them, beside lines hidden whole

everyMotion('win', ['ArrowRight', 'ArrowLeft', 'Mod-ArrowRight', 'Mod-ArrowLeft', 'Shift-Mod-ArrowRight', 'Mod-End', 'Mod-Home'])
