// The lines the core words a Confirm with, read back into the parts a person looks for: a plugin to install as one block
// with its grants, its class and why, the commands a grant runs as command lines, and the class marked higher risk where
// it is. Nothing is added to what the core says and each line's words are the core's own
import { classNames } from '../../api/policy-jobs.ts'
import { commandLine } from './grants.ts'

// A grant that runs commands, its commands as the lines that run them and what the core says after them
export type GrantLine = { text: string, commands: string[] }

// The core words a command grant with each command as a JSON array. Read back as the line that is typed.
// JSON leaves U+2028 and U+2029 as they are, which . matches only with the s flag, here and below
const RUN = /^Run the commands? (\[.*\]) outside the sandbox(.*)$/s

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
const CLASS_LINE = /^(class (?:\d+, ([A-Za-z]+)|unknown[^:]*))(?::\s*(.*))?$/is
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
// and whatever the core says of the version it replaces. Its other lines follow it, each starting with its id and a
// colon, so none reads as a head. A line from the first head on that is neither would be left off the Confirm, so the
// answer is then null and every line is listed. null too for a Confirm that holds no such block
const HEAD = /^(".*") \(([^()\s]+)\)(?:, version .+)?$/s
export function plansOf(lines: readonly string[]): { before: string[], plans: Plan[] } | null {
  const before: string[] = []
  const blocks: { head: string, id: string, own: string[] }[] = []
  for (const [at, line] of lines.entries()) {
    const id = HEAD.exec(line)?.[2]
    const block = blocks.at(-1)
    // A head has a line of its own under it
    if (id !== undefined && lines[at + 1]?.startsWith(`${id}: `)) blocks.push({ head: line, id, own: [] })
    else if (block === undefined) before.push(line)
    else if (line.startsWith(`${block.id}: `)) block.own.push(line.slice(block.id.length + 2))
    else return null
  }
  if (blocks.length === 0) return null
  const plans = blocks.map(({ head, own }): Plan => {
    const classAt = own.findIndex(line => classLine(line) !== null)
    const found = classAt === -1 ? null : classLine(own[classAt]!)
    const grants = (classAt === -1 ? own : own.slice(0, classAt)).map(grantLine)
    const why = [...(found?.why === null || found?.why === undefined ? [] : [found.why]), ...(classAt === -1 ? [] : own.slice(classAt + 1))]
    return { head, grants, class: found, why }
  })
  return { before, plans }
}
