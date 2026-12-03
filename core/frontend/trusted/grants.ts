// A grant as the trusted window draws it: its sentence, and for a command grant each command as a command line apart.
// A word a command line holds that the shell would split or read as something else is in quotes, any other bare
import type { Capability } from '../../api/capabilities.ts'
import { grantSentence } from '../../api/trusted.ts'

const PLAIN = /^[A-Za-z0-9_@%+=:,./-]+$/
const word = (value: string): string => (PLAIN.test(value) ? value : JSON.stringify(value))

// One command as it is typed
export const commandLine = (command: readonly string[]): string => command.map(word).join(' ')

export type GrantView = { sentence: string, commands: string[] }

export function grantView(granted: Capability): GrantView {
  if (granted.type !== 'exec') return { sentence: grantSentence(granted), commands: [] }
  const env = granted.env.length > 0 ? `, with ${granted.env.map(word).join(', ')} from your environment` : ''
  const which = granted.commands.length === 0 ? 'no command' : granted.commands.length === 1 ? 'this command' : 'these commands'
  return { sentence: `Run ${which} outside the sandbox with your rights on this computer${env}`, commands: granted.commands.map(commandLine) }
}
