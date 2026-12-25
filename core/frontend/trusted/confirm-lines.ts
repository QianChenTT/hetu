// The lines the core words a Confirm with, read back into the parts a person looks for: a plugin to install as one block
// with its grants, its class and why, the commands a grant runs as command lines, and the class marked higher risk where
// it is. Nothing is added to what the core says and each line's words are the core's own
import { classNames } from '../../api/policy-jobs.ts'
import { commandLine } from './grants.ts'

// A grant that runs commands, its commands as the lines that run them and what the core says after them
export type GrantLine = { text: string, commands: string[] }

// The core words a command grant with each command as a JSON array. Read back as the line that is typed
const RUN = /^Run the commands? (\[.*\]) outside the sandbox(.*)$/

export function grantLine(line: string): GrantLine {
  const run = RUN.exec(line)
  if (run === null) return { text: line, commands: [] }
  try {
    const parsed: unknown = JSON.parse(`[${run[1]}]`)
    const commands = (parsed as unknown[]).flatMap(command => (Array.isArray(command) && command.every(word => typeof word === 'string') ? [commandLine(command as string[])] : []))
    if (commands.length === 0 || commands.length !== (parsed as unknown[]).length) return { text: line, commands: [] }
    return { text: `Run ${commands.length === 1 ? 'this command' : 'these commands'} outside the sandbox${run[2]}`, commands }
  } catch {
    return { text: line, commands: [] }
  }
}

// The class a line names and whether it is one of higher risk (a network or powerful one, or none known), null for a line
// that is no class line
const CLASS_LINE = /^(class (?:\d+, ([A-Za-z]+)|unknown[^:]*))(?::\s*(.*))?$/i
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
export function classLine(line: string): { class: string, high: boolean, why: string | null } | null {
  const found = CLASS_LINE.exec(line)
  if (found === null) return null
  const name = found[2]
  const known = name === undefined ? undefined : classNames.find(each => each.toLowerCase() === name.toLowerCase())
  const high = known === undefined || known === 'Network' || known === 'Powerful'
  const text = known === undefined ? found[1]! : `${found[1]!.split(',')[0]}, ${known}`
  const why = found[3]
  return { class: capital(text), high, why: why === undefined || why === '' ? null : capital(why) }
}

// One plugin of a Confirm: its head as the core words it, each grant, its class and why the class is what it is
export type Plan = { head: string, grants: GrantLine[], class: ReturnType<typeof classLine>, why: string[] }

// The plugins of an install's Confirm. A plugin's head is its name in quotes, its id in brackets, then its version
// and whatever the core says of the version it replaces. Its other lines each start with its id and a colon, so none
// reads as a head. A head missed here would leave its plugin off the Confirm. null for a Confirm that holds no such block
const HEAD = /^(".*") \(([^()\s]+)\)(?:, version .+)?$/
export function plansOf(lines: readonly string[]): { before: string[], plans: Plan[] } | null {
  const heads = lines.map((line, at) => ({ at, id: HEAD.exec(line)?.[2] })).filter((head): head is { at: number, id: string } => head.id !== undefined && lines.some(line => line.startsWith(`${head.id}: `)))
  if (heads.length === 0) return null
  const plans = heads.map(({ at, id }): Plan => {
    const own = lines.slice(at + 1).filter(line => line.startsWith(`${id}: `)).map(line => line.slice(id.length + 2))
    const classAt = own.findIndex(line => classLine(line) !== null)
    const found = classAt === -1 ? null : classLine(own[classAt]!)
    const grants = (classAt === -1 ? own : own.slice(0, classAt)).map(grantLine)
    const why = [...(found?.why === null || found?.why === undefined ? [] : [found.why]), ...(classAt === -1 ? [] : own.slice(classAt + 1))]
    return { head: lines[at]!, grants, class: found, why }
  })
  return { before: lines.slice(0, heads[0]!.at), plans }
}
