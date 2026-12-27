// The startup flow (D-672, D-679, D-744, D-750): four steps, one drawn at a time, on the trusted window's first tab.
// hetu ships no plugin, so every install goes through it: the notes folder, the first plugin installed with the Install
// button's controls, one line saying where the plugin installed is approved, then what a grant is. The approve
// step has no control, so nothing is approved there. It is marked done once a plugin is approved and none waits for
// Approve. While the flow is due it has no way out. Once a plugin is installed it ends and stays on its tab
import type { ListedPlugin, SecurityList } from '../../api/actions.ts'
import { pluginsInFolder, waitsForApprove } from '../../api/trusted.ts'

// The release the install step fills in, only as a suggestion the human edits or replaces
export const SUGGESTED_LINK = 'https://github.com/QianChenTT/hetu-plugins'

// Where the human approves the plugin installed: the install's own Confirm, or Approve in the plugin list for a plugin
// copied into the plugin folder by hand
export const APPROVE_LINE = 'Approve what you installed in its Confirm at the top of this window, or with Approve in the Plugins tab for a plugin copied in by hand'

// Said in the place of an install form until the start scanned the plugin folder, since a plugin may be installed that the
// list doesn't name yet and an install is refused until then
export const LOOKING = 'hetu is still looking at the plugins'

// offers is the control the step draws: the folder dialog, the Install button's controls or none
export type StartupStep = { title: string, lines: string[], done: string | null, offers: 'folder' | 'install' | null }
// at is the step drawn. due says the flow has not ended, so the guide draws no way out. held is why Next is held on the
// step drawn, null for a Next that goes on. left is what the last step says is left while the guide is due, null for none
export type Startup = { steps: StartupStep[], at: number, suggested: string, due: boolean, held: string | null, left: string | null }

const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

// at is the step the human went to or the guide was drawn at, else the first step not done
export function startupScreen(list: SecurityList, at: number | null): Startup | null {
  if (list.stopped !== null) return null
  const steps = stepsOf(list)
  const first = steps.findIndex(step => step.done === null)
  const drawn = at ?? (first === -1 ? 0 : first)
  const held = drawn === 0 && list.luoshu === null ? 'Pick a folder and confirm it to go on'
    : drawn === 1 && !list.scanned ? LOOKING
      : drawn === 1 && pluginsInFolder(list) === 0 ? 'Install a plugin to go on' : null
  const left = list.startupDue && drawn === steps.length - 1 ? 'Install a plugin to finish' : null
  return { steps, at: drawn, suggested: SUGGESTED_LINK, due: list.startupDue, held, left }
}

// Whether a folder picked waits for its Confirm
export const folderWaits = (list: SecurityList) => list.requests.some(request => request.kind === 'luoshu.pick')

// What the guide says of the folder picked last. The window draws the first request, so only then is its Confirm above
function folderLine({ requests }: SecurityList): string[] {
  const last = requests.findLastIndex(request => request.kind === 'luoshu.pick')
  if (last === -1) return []
  return [last === 0 ? 'The folder you picked waits for your Confirm' : 'The folder you picked waits for your Confirm, behind what waits first']
}

// A folder plugin on, classed or holding an item was approved. One off with no class and no items reads as not approved,
// and one refused never runs, so it is approved for nothing
const isApproved = (plugin: ListedPlugin) => plugin.from === 'folder' && plugin.state !== 'refused' && (plugin.on || plugin.class !== null || plugin.items.length > 0)

// How many plugins are approved, null with none or with one left to approve
function approvedOf({ plugins }: SecurityList): string | null {
  const approved = plugins.filter(isApproved).length
  return approved === 0 || plugins.some(waitsForApprove) ? null : `${counted(approved, 'plugin', 'plugins')} approved`
}

function stepsOf(list: SecurityList): StartupStep[] {
  const inFolder = pluginsInFolder(list)
  return [
      {
        title: 'Pick the notes folder',
        lines: [
          'hetu works on the notes in one folder you pick, and hetu itself reaches nothing outside it',
          ...folderLine(list),
        ],
        done: list.luoshu === null ? null : `Notes folder: ${list.luoshu}`,
        offers: 'folder',
      },
      {
        title: 'Install your first plugin',
        lines: ['hetu comes with no plugins. Install one from a zip, a folder or a GitHub link'],
        done: inFolder === 0 || !list.scanned ? null : `${counted(inFolder, 'plugin', 'plugins')} in the plugin folder`,
        offers: list.scanned ? 'install' : null,
      },
      {
        title: 'Approve it',
        lines: [APPROVE_LINE],
        done: list.scanned ? approvedOf(list) : null,
        offers: null,
      },
      {
        title: 'What a grant is',
        lines: [
          'A grant is one thing a plugin may do, such as read the notes in one folder. A plugin gets only the grants you approved and runs in a sandbox of its own, unless a grant says it runs commands outside it',
          'Each grant has its own switch in the plugin list. Switching one off applies at once',
        ],
        done: null,
        offers: null,
      },
  ]
}
