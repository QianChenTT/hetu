import { START_HUNG, type StoppedMode } from '../../api/actions.ts'

export type Choice = 'retry' | 'switch-off' | 'quit'
// The stopped mode as the trusted page shows it: the control, the lines, the choices and what each does
export type StoppedScreen = { control: string, lines: string[], choices: Choice[], says?: Partial<Record<Choice, string>> }

// The log failing, an install list that doesn't check out and a control that judges yes or no failing at start stop
// hetu. The list is hetu's own files damaged, which only its installer puts back. A control that failed at start is
// tried again or switched off, which counts as the human's switch. The first line is the failure, then what the control
// does, then each choice with what it does
const whatItDoes: Readonly<Record<string, string>> = {
  gate: 'The gate checks every call a plugin makes against what it was granted',
  log: 'The event log records every change of what plugins may do',
}
// What starting without a control means, in a person's words, for the controls that can fail at start
const withoutIt: Readonly<Record<string, string>> = {
  gate: 'every plugin can then do everything its grants name with nothing checked, until you switch the gate on',
  log: 'nothing is recorded until you switch recording on',
}
export function stoppedScreen(mode: StoppedMode): StoppedScreen {
  const hung = mode.reason === START_HUNG
  const lines = [mode.why === 'start-failed'
    ? (hung ? `The ${mode.control}’s start hung, so hetu stopped` : `The ${mode.control} didn’t start, so hetu stopped`)
    : mode.control === 'log' ? 'The event log can’t write, so hetu stopped' : 'hetu’s install list doesn’t check out, so hetu stopped']
  const does = whatItDoes[mode.control]
  if (does !== undefined) lines.push(does)
  const without = `starts hetu without the ${mode.control === 'log' ? 'log' : mode.control}, so ${withoutIt[mode.control] ?? 'nothing it checks is checked'}. Asks you to type ${mode.control === 'log' ? 'recording' : mode.control}`
  if (mode.why === 'start-failed') {
    return {
      control: mode.control, lines, choices: ['retry', 'switch-off', 'quit'],
      says: { retry: hung ? 'starts hetu again, which may hang again' : 'starts hetu again, for a failure that has passed', 'switch-off': without, quit: 'closes hetu' },
    }
  }
  const log = mode.control === 'log'
  if (mode.again) lines.push('hetu already started again once after a failure, so it didn’t start again on its own')
  lines.push(log
    ? 'Free space or fix the data folder’s permissions, then press Try again'
    : 'Repair hetu with its installer to get its files back')
  const choices: Choice[] = log ? ['retry', 'switch-off', 'quit'] : ['quit']
  return {
    control: mode.control, lines, choices,
    says: log
      ? { retry: 'starts hetu again, once you freed space or fixed the folder', 'switch-off': without.replace('Asks you to type recording', 'Asks you to confirm'), quit: 'closes hetu' }
      : { quit: 'closes hetu' },
  }
}
