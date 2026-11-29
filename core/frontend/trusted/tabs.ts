// The tabs on the left and the picked tab's content on the right, drawn anew into hosts of their own on each change. What
// waits for a Confirm is drawn by requests.tsx
import type { Change } from '../../api/changes.ts'
import { controlKey, sameControl } from './focus.ts'
import type { Startup } from './startup.ts'
import { limitChange, type PluginAction, type Screen, type Switch, type Tab, type TrustedPage } from './view.ts'

// Every string goes in as text, never markup
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
  const made = document.createElement(tag)
  if (text !== undefined) made.textContent = text
  return made
}

function button(text: string, act: () => void): HTMLButtonElement {
  const made = element('button', text)
  made.type = 'button'
  made.addEventListener('click', act)
  return made
}

// A field in quotes, drawn in a fixed-width face that wraps anywhere, so I and l read apart and its end stays in view
// however long it is
function labelOf(text: string): HTMLSpanElement {
  const made = element('span', text)
  made.className = 'label'
  return made
}

// A switch's line with the button that asks for its change
function switchLine(page: TrustedPage, row: Switch, className?: string): HTMLParagraphElement {
  const line = element('p', row.line)
  if (className !== undefined) line.className = className
  const { change } = row
  if (change !== null) line.append(button('on' in change && change.on ? 'Switch on' : 'Switch off', () => page.ask(change)))
  return line
}

// What was typed in each link field, kept across draws
const typedLinks = new Map<string, string>()

// The Install button's controls: main's dialog for a zip or a folder, or a link whose release the core looks up
function installControls(page: TrustedPage, field: string, words: string, suggested: string): HTMLDivElement {
  const controls = element('div')
  controls.className = 'install-controls'
  const label = element('label', `${words} `)
  const link = element('input')
  link.type = 'url'
  link.autocomplete = 'off'
  link.spellcheck = false
  link.value = typedLinks.get(field) ?? suggested
  link.dataset.key = `link:${field}`
  link.addEventListener('input', () => typedLinks.set(field, link.value))
  label.append(link)
  controls.append(
    button('Install from a zip', () => page.installer.pick('zip')), button('Install from a folder', () => page.installer.pick('folder')),
    label, button('Find its release', () => page.installer.find(link.value)),
  )
  return controls
}

// The startup flow: where it stands, each step's name a button going to it, then one step with what it has done and
// the control it offers, then Back and Next, and Done and Go to Plugins only once the flow ended. An install stays a
// request here, so its Confirm is drawn above and waits out the delay
function guideSection(page: TrustedPage, startup: Startup): HTMLElement {
  const section = element('section')
  section.className = 'startup'
  const heading = element('h2', 'Get started with hetu')
  heading.id = 'startup-heading'
  section.setAttribute('aria-labelledby', heading.id)
  const where = element('ol')
  where.className = 'guide-steps'
  where.setAttribute('aria-label', 'Steps')
  for (const [at, step] of startup.steps.entries()) {
    const item = element('li')
    const go = button(step.done === null ? step.title : `${step.title} (done)`, () => page.guideTo(at))
    go.dataset.key = `guide-step:${at}`
    if (step.done !== null) item.className = 'done-step'
    if (at === startup.at) go.setAttribute('aria-current', 'step')
    item.append(go)
    where.append(item)
  }
  const step = startup.steps[startup.at]!
  const body = element('div')
  body.className = 'guide-step'
  body.append(element('h3', `Step ${startup.at + 1} of ${startup.steps.length}: ${step.title}`), ...step.lines.map(line => element('p', line)))
  if (step.done !== null) {
    const done = element('p', step.done)
    done.className = 'done'
    body.append(done)
  }
  if (step.offers === 'folder') body.append(button('Pick a folder', () => page.pickFolder()))
  if (step.offers === 'install') body.append(installControls(page, 'startup', 'or from a GitHub link, a suggestion to edit or replace', startup.suggested))
  const moves = element('p')
  moves.className = 'guide-moves'
  // Keyed so focus stays on the move pressed when Back goes on the first step or Next turns into Done
  const keyed = (made: HTMLButtonElement, key: string) => {
    made.dataset.key = key
    return made
  }
  if (startup.at > 0) moves.append(keyed(button('Back', () => page.guideTo(startup.at - 1)), 'guide-back'))
  if (startup.at < startup.steps.length - 1) moves.append(keyed(button('Next', () => page.guideTo(startup.at + 1)), 'guide-next'))
  else if (!startup.due) moves.append(keyed(button('Done', () => page.leaveGuide()), 'guide-next'))
  if (!startup.due) moves.append(button('Go to Plugins', () => page.leaveGuide()))
  section.append(heading, where, body, moves)
  return section
}

// The tabs on the left with what stays in reach below them, Restart and Quit. Up and Down move between the tabs
function sideBar(page: TrustedPage, shown: Screen): HTMLElement {
  const nav = element('nav')
  nav.className = 'side'
  nav.setAttribute('aria-label', 'Settings and hetu')
  const list = element('div')
  list.setAttribute('role', 'tablist')
  list.setAttribute('aria-orientation', 'vertical')
  list.setAttribute('aria-label', 'Settings')
  for (const [at, tab] of shown.tabs.entries()) {
    const made = button(tab.label, () => page.pickTab(tab.id))
    if (tab.mark !== null) {
      const mark = element('span', tab.mark)
      mark.className = 'mark'
      made.append(' ', mark)
    }
    made.id = `tab-${tab.id}`
    made.className = 'tab'
    made.dataset.key = `tab:${tab.id}`
    made.setAttribute('role', 'tab')
    made.setAttribute('aria-selected', String(tab.id === shown.tab))
    made.setAttribute('aria-controls', 'panel')
    made.tabIndex = tab.id === shown.tab ? 0 : -1
    made.addEventListener('keydown', event => {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (step === 0) return
      event.preventDefault()
      const next = shown.tabs[(at + step + shown.tabs.length) % shown.tabs.length]!
      page.pickTab(next.id)
      document.getElementById(`tab-${next.id}`)?.focus()
    })
    list.append(made)
  }
  const app = element('div')
  app.className = 'app-actions'
  app.append(
    button('Restart hetu', () => page.relaunch()),
    button('Quit', () => page.quit()),
  )
  nav.append(list, app)
  return nav
}

// What the picked tab holds
function tabContent(page: TrustedPage, shown: Screen, tab: Tab): HTMLElement[] {
  if (tab === 'start') return shown.startup === null ? [] : [guideSection(page, shown.startup)]
  if (tab === 'plugins') {
    const list = element('section')
    list.className = 'plugins'
    list.append(element('h2', 'Plugins'), installControls(page, 'list', 'or from a GitHub link', ''))
    for (const plugin of shown.plugins) {
      const row = element('div')
      row.className = 'plugin'
      row.append(element('p', plugin.line))
      for (const action of plugin.actions) row.append(button(actionLabels[action], () => act(page, plugin.id, action)))
      for (const item of plugin.items) {
        const line = element('p', item.line)
        line.className = 'item'
        line.append(button(item.on ? 'Switch off' : 'Switch on', () => page.ask({
          kind: item.on ? 'item.off' : 'item.on', plugin: plugin.id, capability: item.capability,
        } as Change)))
        row.append(line)
      }
      for (const own of plugin.switches) row.append(switchLine(page, own, 'item'))
      list.append(row)
    }
    const install = element('section')
    install.className = 'install'
    install.append(element('h2', 'Install'), element('p', shown.installNote))
    return [list, install]
  }
  if (tab === 'switches') {
    const switches = element('section')
    switches.append(element('h2', 'Switches'))
    for (const row of shown.switches) switches.append(switchLine(page, row))
    switches.append(element('p', 'hetu recommends keeping every security plugin on'))
    // Dev mode is a group of settings, each loosening what loads
    const dev = element('section')
    dev.append(element('h2', 'Dev'))
    for (const row of shown.dev) dev.append(switchLine(page, row))
    return [switches, dev]
  }
  if (tab === 'notes') {
    const luoshu = element('section')
    luoshu.className = 'luoshu'
    luoshu.append(element('h2', 'Notes folder'))
    const folderLine = element('p', shown.luoshu)
    folderLine.append(button('Pick a folder', () => page.pickFolder()))
    luoshu.append(folderLine, element('p', 'A new folder waits for your Confirm'))
    return [luoshu]
  }
  if (tab === 'identities') {
    const identities = element('section')
    identities.className = 'identities'
    identities.append(element('h2', 'Identities'), element('p', shown.identities.about))
    for (const row of shown.identities.rows) {
      const line = element('p')
      line.className = 'identity'
      line.append(labelOf(row.label), document.createTextNode(row.line))
      const { change } = row
      if (change !== null) line.append(button('Revoke', () => page.ask(change)))
      identities.append(line)
    }
    return [identities]
  }
  return limitsContent(page, shown)
}

function limitsContent(page: TrustedPage, shown: Screen): HTMLElement[] {
  const limits = element('section')
  limits.className = 'limits'
  limits.append(element('h2', 'Limits'))
  limits.append(element('p', 'Each runs at the fixed value unless you set one, for all plugins or for one. Every change waits for your Confirm'))
  for (const limit of shown.limits) {
    const row = element('div')
    row.className = 'limit'
    const set = [...(limit.all !== null ? [`all: ${limit.all}`] : []), ...limit.plugins.map(one => `${one.plugin}: ${one.value}`)]
    row.append(element('p', [limit.constant, `fixed ${limit.fixed}`, ...set].join(' · ')))
    const value = element('input')
    value.inputMode = 'numeric'
    value.autocomplete = 'off'
    value.spellcheck = false
    value.setAttribute('aria-label', `New value for ${limit.constant}`)
    const who = element('select')
    who.setAttribute('aria-label', `Who ${limit.constant} is set for`)
    who.append(new Option('all plugins', ''))
    for (const plugin of shown.plugins) who.append(new Option(plugin.id, plugin.id))
    row.append(value, who, button('Set', () => {
      const change = limitChange(limit.constant, value.value, who.value === '' ? null : who.value)
      if (change === null) page.say('Type a whole number from 1 up')
      else page.ask(change)
    }))
    limits.append(row)
  }
  return [limits]
}

// Where the tabs draw: side holds the tabs, panel the picked tab's content
export type TabHosts = { side: HTMLElement, panel: HTMLElement }

// Nothing while hetu is stopped
export function drawTabs(page: TrustedPage, shown: Screen, { side, panel }: TabHosts): void {
  const stopped = shown.stopped !== null
  side.hidden = panel.hidden = stopped
  panel.setAttribute('aria-labelledby', `tab-${shown.tab}`)
  redraw(side, stopped ? [] : [sideBar(page, shown)])
  redraw(panel, stopped ? [] : tabContent(page, shown, shown.tab))
}

// Marked and not disabled, since disabling the control that has focus drops it
export function greyTabs({ side, panel }: TabHosts, grey: boolean): void {
  for (const control of [side, panel].flatMap(host => [...host.querySelectorAll(CONTROLS)])) {
    if (grey) control.setAttribute('aria-disabled', 'true')
    else control.removeAttribute('aria-disabled')
  }
}

function redraw(host: HTMLElement, parts: HTMLElement[]): void {
  const focused = focusedIn(host)
  host.replaceChildren(...parts)
  if (focused !== null) refocus(host, focused)
}

const CONTROLS = 'button, input, select, summary'
type Focused = { key: string, nth: number, start: number | null, end: number | null }

// The control that has focus in a host, by its key and its place among its namesakes, with the caret of a field
function focusedIn(host: HTMLElement): Focused | null {
  const active = document.activeElement
  if (!(active instanceof HTMLElement) || !host.contains(active)) return null
  const key = controlKey(active)
  const controls = [...host.querySelectorAll<HTMLElement>(CONTROLS)]
  const nth = controls.filter(control => controlKey(control) === key).indexOf(active)
  const field = active instanceof HTMLInputElement && active.type !== 'checkbox' ? active : null
  return { key, nth, start: field?.selectionStart ?? null, end: field?.selectionEnd ?? null }
}

function refocus(host: HTMLElement, focused: Focused): void {
  const again = sameControl([...host.querySelectorAll<HTMLElement>(CONTROLS)], focused.key, focused.nth)
  if (again === null) return
  again.focus({ preventScroll: true })
  if (again instanceof HTMLInputElement && focused.start !== null) again.setSelectionRange(focused.start, focused.end)
}

const actionLabels: Record<PluginAction, string> = {
  approve: 'Approve', 'switch-on': 'Switch on', 'switch-off': 'Switch off', stop: 'Stop', restart: 'Restart',
  reset: 'Reset', remove: 'Remove',
}

function act(page: TrustedPage, plugin: string, action: PluginAction): void {
  if (action === 'stop') return page.stop(plugin)
  if (action === 'restart') return page.restart(plugin)
  const kinds = {
    approve: 'plugin.approve', 'switch-on': 'plugin.on', 'switch-off': 'plugin.off', reset: 'plugin.reset', remove: 'plugin.remove',
  } as const
  page.ask({ kind: kinds[action], plugin })
}
