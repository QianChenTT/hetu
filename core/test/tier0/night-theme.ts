// A dark theme as a plugin brings one, since no shipped plugin has a theme: the look is checked under it beside
// hetu's own light one. Its two fonts differ, so what follows which shows. Its worker does nothing
import { API_VERSION } from '../../api/manifest.ts'
import { definePlugin } from '../../sdk/plugin.ts'

export const nightManifest = {
  id: 'night', name: 'Night', version: '1.0.0', api: `^${API_VERSION}`, entries: { worker: 'worker.js' }, capabilities: [],
  theme: {
    tokens: {
      'color-bg': '#101010', 'color-fg': '#eeeeee', 'color-muted': '#a8a8a8', 'color-accent': '#8ab4f8', 'color-border': '#555555',
      'color-surface': '#202020', 'color-selection': '#264f78', 'font-ui': 'Georgia', 'font-editor': 'Courier', 'font-size': '14px',
    },
  },
}

export default definePlugin({ start() {} })
