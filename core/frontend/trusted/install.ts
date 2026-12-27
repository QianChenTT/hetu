// The Install button's flow, kept apart from the DOM: a zip or a folder picked in main's dialog or a link's release,
// staged by the core, then the plugins found with Install, which asks for plugin.install as a security request. One
// installed at its version already is left out, and one of class 4 waits for the human's tick. The Confirm that installs
// and approves them is that request's, in the plugins manager's words. The box's words are this file's and
// api/trusted.ts's, a plugin's own text only quoted
import type { Change } from '../../api/changes.ts'
import { MAX_LINK_LENGTH, type InstallProblem, type ReleaseAsset, type StagedPlugin, type StagedProblem, type StagedSource } from '../../api/actions.ts'
import { isNewer } from '../../api/plugin-version.ts'
import { classNames } from '../../api/policy-jobs.ts'
import { type Denial, installProblemDenials, installProblemWords, olderThan, sourceLine, UNSIGNED } from '../../api/trusted.ts'
import { grantView, type GrantView } from './grants.ts'
import { installedText } from './words.ts'

export type InstallFlow =
  | { step: 'assets', release: string, link: string, tag: string, assets: ReleaseAsset[] }
  | { step: 'found', staged: string, source: StagedSource, plugins: StagedPlugin[], picked: ReadonlySet<string>, busy: boolean }

// high marks class 3 and 4 and a class not known. lines are the grant risk classifier's on why
export type FoundRow = { id: string, label: string, line: string, high: boolean, lines: string[], grants: GrantView[], problem: string | null, picked: boolean }

// What the box over the plugin list draws: a release's zips to pick from, or the plugins found under their Confirm,
// ready once one is ticked and busy while it is on its way. leftOut names each one not listed, null for none. With none
// listed there is nothing to install
export type InstallBox =
  | { step: 'assets', heading: string, assets: { line: string }[] }
  | { step: 'found', staged: string, source: string, unsigned: string, plugins: FoundRow[], leftOut: string | null, count: string, ready: boolean, busy: boolean }

const quoted = (value: string) => JSON.stringify(value)

const refused: Readonly<Record<StagedProblem, string>> = {
  invalid: 'Its manifest doesn’t parse or check out, so what it asks for can’t be read and it can’t be installed',
  'install-only': 'It asks for what only hetu’s own parts hold, so it can’t be installed',
  api: 'It needs a hetu API this hetu doesn’t have, so it can’t be installed',
  reserved: 'Its id is one hetu keeps, so it can’t be installed',
  unapproved: 'A folder for this plugin is already there and hetu never approved it. Remove it first',
}

// An api refusal by the side of this hetu the plugin was made for
const madeFor = {
  older: 'It was written for an older hetu than this one, so it can’t be installed. Ask its author for a version made for this hetu',
  newer: 'It was written for a newer hetu than this one, so it can’t be installed. Update hetu first',
} as const

// The problem's words, an api refusal's by the hetu the plugin was made for
function refusalOf(plugin: StagedPlugin): string | null {
  if (plugin.problem === null) return null
  return plugin.problem === 'api' && plugin.madeFor !== null ? madeFor[plugin.madeFor] : refused[plugin.problem]
}

// A type a later major removed is the core's own name and shown as one this hetu no longer has, in place of the rest
// of the list, which is not what the plugin asked for
function grantsOf(plugin: StagedPlugin): GrantView[] {
  const plain = (sentence: string): GrantView => ({ sentence, commands: [] })
  if (plugin.problem === 'invalid') return []
  if (plugin.removedTypes.length > 0) return plugin.removedTypes.map(type => plain(`It names ${type}, which this hetu no longer has`))
  const asked = plugin.capabilities.length === 0 ? [plain('It asks for nothing')] : plugin.capabilities.map(grantView)
  return plugin.shortcut === null ? asked : [...asked, plain(plugin.shortcut)]
}

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`)

// Installed already at the version found
const isInstalled = ({ version, replaces }: StagedPlugin) => version !== null && version === replaces

const canInstall = (plugin: StagedPlugin) => plugin.problem === null && !isInstalled(plugin)

// undefined for a class not known, which counts as 4
const classNameOf = (plugin: StagedPlugin): typeof classNames[number] | undefined => (plugin.class === null ? undefined : classNames[plugin.class])

// Class 4 waits for the human's own tick
function startsTicked(plugin: StagedPlugin): boolean {
  const name = classNameOf(plugin)
  return canInstall(plugin) && name !== undefined && name !== 'Powerful'
}

// What isn't listed, in the core's words, so nothing goes unseen
function leftOutOf(plugins: StagedPlugin[]): string | null {
  const names = plugins.filter(isInstalled).map(({ id, version }) => `${id} ${version}`)
  if (names.length === 0) return null
  const all = names.length === plugins.length
  return `${all ? 'Every plugin found is already installed at its version, so there is nothing to install' : 'Already installed at this version and left out'}: ${names.join(', ')}`
}

// The version a plugin replaces, said plainly when the one found is older, empty for a new plugin
function replacesOf({ version, replaces }: StagedPlugin): string[] {
  if (replaces === null) return []
  return [version !== null && isNewer(replaces, version) ? olderThan(replaces) : `replaces version ${replaces}`]
}

// The plugin's name as its author wrote it in quotes, then its id and version as hetu read them. A class is said once: line
// holds it, and the reasons below drop what only says it again. A plugin that can't install has no class line
function rowOf(plugin: StagedPlugin, picked: ReadonlySet<string>): FoundRow {
  const label = [plugin.name === null ? plugin.id : `${quoted(plugin.name)} (${plugin.id})`, ...(plugin.version === null ? [] : [`version ${plugin.version}`])].join(', ')
  const name = classNameOf(plugin)
  const high = plugin.problem === null && (name === undefined || name === 'Network' || name === 'Powerful')
  const known = name === undefined ? 'Class unknown, counted as 4' : `Class ${plugin.class}, ${name}`
  const classed = plugin.problem === null
  return {
    id: plugin.id,
    label,
    line: classed ? [known, ...replacesOf(plugin)].join(' · ') : '',
    high,
    // A reason leads with the class it explains, which the line above says already
    lines: classed ? plugin.lines.map(reasonOf).filter(line => line !== '') : [],
    grants: grantsOf(plugin),
    problem: refusalOf(plugin),
    picked: canInstall(plugin) && picked.has(plugin.id),
  }
}

// A reason without the class it starts with, in a capital
function reasonOf(line: string): string {
  const reason = line.replace(/^class [^:]+(?::\s*|$)/i, '')
  return reason.charAt(0).toUpperCase() + reason.slice(1)
}

export function installBox(flow: InstallFlow | null): InstallBox | null {
  if (flow === null) return null
  if (flow.step === 'assets') {
    return {
      step: 'assets',
      heading: `Pick a zip from the release ${quoted(flow.tag)} of ${quoted(flow.link)}`,
      assets: flow.assets.map(asset => ({ line: `${quoted(asset.name)}, ${size(asset.bytes)}` })),
    }
  }
  const plugins = flow.plugins.filter(plugin => !isInstalled(plugin)).map(plugin => rowOf(plugin, flow.picked))
  const ticked = plugins.filter(row => row.picked).length
  return {
    step: 'found', staged: flow.staged, source: sourceLine(flow.source), unsigned: UNSIGNED, plugins, leftOut: leftOutOf(flow.plugins),
    count: `${ticked} of ${plugins.filter(row => row.problem === null).length} ticked`, ready: ticked > 0, busy: flow.busy,
  }
}

// What the page's status line says aloud when the box changes, null with no box
export function installSay(box: InstallBox | null): string | null {
  if (box === null) return null
  if (box.step === 'assets') return box.heading
  const leftOut = box.leftOut === null ? [] : [box.leftOut]
  if (box.plugins.length === 0) return ['Nothing to install', box.source, ...leftOut].join('. ')
  const count = `${box.plugins.length} plugin${box.plugins.length === 1 ? '' : 's'} found`
  return [count, box.source, ...leftOut, 'Tick the ones to install, then Install'].join('. ')
}

// The core's answer as the page hears it
type Reply = { ok?: unknown, result?: unknown, refusal?: { code?: unknown } }

// What the flow needs of the page: a call to the core, settling an answer with a note of the flow's own and drawing
// again with no answer
export type InstallHost = {
  call(action: string, args: unknown, then?: (reply: Reply) => void): void
  // beside has the note stand beside the control pressed and not above the tabs. denied is the word a problem's note is
  // drawn under, which an answer that went through carries no code for
  settle(reply: Reply, note?: string, beside?: boolean, denied?: Denial): void
  // The request the core held for the install, whose Confirm says what went in
  held(requestId: string, change: Change): void
  redraw(): void
}

const problemOf = (result: unknown) => (result as { problem?: InstallProblem } | null)?.problem

// A GitHub repository or release by its link, which the core resolves. Anything else isn't asked for
const GITHUB_LINK = /^https:\/\/github\.com\/[^\s/]+\/[^\s/]+/

// Each start (a pick, a link, a zip of a release) is numbered and only the latest one's answers apply. An older one's
// staging is dropped. The box shown stays until a newer staging is there to replace it, so a source that fails leaves
// the box the human was reading
export class Installer {
  flow: InstallFlow | null = null
  private readonly host: InstallHost
  private latest = 0

  constructor(host: InstallHost) {
    this.host = host
  }

  // main's dialog for a zip or a folder, which main stages at once, so no path passes through the page. A cancelled
  // dialog answers null and changes nothing
  pick(source: 'zip' | 'folder'): void {
    const mine = ++this.latest
    this.host.call('app.stagePicked', { source }, reply => {
      if (reply.ok === true && reply.result === null) return
      this.took(mine, reply)
    })
  }

  // A release with one zip is staged at once, one with several waits for the human to pick
  find(typed: string): void {
    const link = typed.trim()
    if (link === '') return this.host.settle({ ok: true }, 'Paste a link to a GitHub repository or release', true)
    if (link.length > MAX_LINK_LENGTH || !GITHUB_LINK.test(link)) return this.settleBeside({ ok: true }, 'not-github')
    const mine = ++this.latest
    this.host.call('core.findRelease', { link }, reply => {
      if (mine !== this.latest) return
      const problem = problemOf(reply.result)
      if (reply.ok !== true || problem !== undefined) return this.settleBeside(reply, problem)
      const { release, tag, assets } = reply.result as { release: string, tag: string, assets: ReleaseAsset[] }
      if (assets.length === 1) return this.stage(release, 0)
      this.replace({ step: 'assets', release, link, tag, assets })
      this.host.settle(reply)
    })
  }

  // A zip of the release shown, named by its place in the list main answered
  asset(place: number): void {
    if (this.flow?.step === 'assets') this.stage(this.flow.release, place)
  }

  tick(id: string, on: boolean): void {
    if (this.flow?.step !== 'found' || this.flow.busy) return
    const picked = new Set(this.flow.picked)
    if (on) picked.add(id)
    else picked.delete(id)
    this.flow = { ...this.flow, picked }
    this.host.redraw()
  }

  // The request for the staging the human saw, once. A click on a staging no longer shown, or while one request is on
  // its way, sends nothing. An answer clears only the box it was for. Held, the request is the Confirm and holds the
  // staging, which its Cancel drops, so the box goes and the staging stays. Applied at once, with the Confirm off or the
  // security view off, the plugins are in. A staging gone drops the box, one that no longer holds what was drawn drops
  // the staging with it, and any other refusal keeps the box to ask again
  install(shown: string): void {
    const flow = this.flow
    if (flow?.step !== 'found' || flow.staged !== shown || flow.busy) return
    const plugins = flow.plugins.filter(plugin => canInstall(plugin) && flow.picked.has(plugin.id)).map(({ id, digest }) => ({ id, digest }))
    if (plugins.length === 0) return
    this.flow = { ...flow, busy: true }
    this.host.redraw()
    const change = { kind: 'plugin.install' as const, staged: flow.staged, plugins }
    this.host.call('security.request', { change }, reply => {
      const code = reply.ok === true ? null : reply.refusal?.code
      const current = this.flow?.step === 'found' && this.flow.staged === shown ? this.flow : null
      if (current !== null) this.flow = reply.ok === true || code === 'not-found' || code === 'stale' ? null : { ...current, busy: false }
      if (code === 'stale') this.host.call('core.unstage', { staged: shown })
      const { applied, held } = (reply.ok === true ? reply.result as { applied?: unknown, held?: unknown } | null : null) ?? {}
      if (typeof held === 'string') this.host.held(held, change)
      this.host.settle(reply, applied === true ? installedText(change) : undefined)
    })
  }

  // Answers still on their way are dropped with the box
  cancel(): void {
    this.latest++
    this.replace(null)
    this.host.redraw()
  }

  // A staging the core holds is dropped as the box moves on, with no answer waited for. One whose request is on its
  // way is the core's to drop
  private replace(next: InstallFlow | null): void {
    const old = this.flow
    if (old?.step === 'found' && !old.busy) this.host.call('core.unstage', { staged: old.staged })
    this.flow = next
  }

  private stage(release: string, zip: number): void {
    const mine = ++this.latest
    this.host.call('core.stage', { release, zip }, reply => this.took(mine, reply))
  }

  // What a press gave nothing for, beside the Install controls: a problem in its words and under its word, or the
  // core's refusal as the page says it
  private settleBeside(reply: Reply, problem: InstallProblem | undefined): void {
    if (problem === undefined) return this.host.settle(reply, undefined, true)
    this.host.settle(reply, installProblemWords[problem], true, installProblemDenials[problem])
  }

  // A staging's answer, for the latest start only. An older one's staging is dropped
  private took(mine: number, reply: Reply): void {
    const problem = problemOf(reply.result)
    const result = reply.result as { staged?: string, source: StagedSource, plugins: StagedPlugin[] } | null
    if (mine !== this.latest) {
      if (reply.ok === true && typeof result?.staged === 'string') this.host.call('core.unstage', { staged: result.staged })
      return
    }
    if (reply.ok !== true || problem !== undefined || result === null || result.staged === undefined) {
      return this.settleBeside(reply, problem)
    }
    const picked = new Set(result.plugins.filter(startsTicked).map(plugin => plugin.id))
    this.replace({ step: 'found', staged: result.staged, source: result.source, plugins: result.plugins, picked, busy: false })
    this.host.settle(reply)
  }
}
