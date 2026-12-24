// Random sequences of a person's commands on the driven build with the shipped plugins, each command checked against a
// model (commands.ts). One instance to a sequence, a few long sequences. The seed is fixed, so a red is the change's
// and replays by itself. core/test/README.md says how to explore other seeds and replay one
import * as fc from 'fast-check'
import { describe, it } from 'vitest'
import { DRIVEN_SEQUENCES, onCi } from '../../waits.ts'
import { start } from '../instance.ts'
import { commandArbitraries, modelOf, SEED_NOTES } from './commands.ts'
import { binned, step } from './steps.ts'

const SEED = 198
const SEQUENCES = 2
const COMMANDS = 30

const { HETU_COMMANDS_SEED: seed, HETU_COMMANDS_PATH: at, HETU_COMMANDS_REPLAY_PATH: replayPath, HETU_COMMANDS_COUNT: count } = process.env
const sequences = Number(count ?? SEQUENCES)
// By hand, on another seed or count, a failure is shrunk. Each try costs a start, so CI and the fixed seed end on the
// first failure
const exploring = !onCi(process.env) && (seed !== undefined || count !== undefined)

describe('random commands on the driven build', () => {
  // By hand the limit grows with the count, and a shrink has ten sequences more
  it('keeps hetu and the model agreeing', { timeout: exploring ? DRIVEN_SEQUENCES * (sequences + 10) : DRIVEN_SEQUENCES }, async context => {
    const property = fc.asyncProperty(fc.commands(commandArbitraries, { maxCommands: COMMANDS, size: 'max', replayPath }), async commands => {
      // The test's limit ends the test but not this, so it stops by itself with its instance quit
      const { signal } = context
      signal.throwIfAborted()
      const instance = await start(context, { notes: { ...SEED_NOTES } })
      try {
        signal.throwIfAborted()
        const editor = await instance.editor()
        const bin = await binned(instance)
        await step(instance, state => (state.files?.rows?.length ?? 0) > 0)
        await fc.asyncModelRun(() => ({ model: modelOf(SEED_NOTES), real: { instance, editor, bin, signal } }), commands)
      } finally {
        await instance.quit()
      }
    })
    await fc.assert(property, { seed: Number(seed ?? SEED), path: at, numRuns: sequences, endOnFailure: !exploring }).catch((err: unknown) => {
      // The first line stays the failure's own, which a public log may print. The rest is fast-check's report, the
      // seed, path and replayPath among it
      const { message: report, cause } = err as Error
      if (!(cause instanceof Error)) throw err
      const failure = new Error(`${cause.message}\nreplay with HETU_COMMANDS_SEED, HETU_COMMANDS_PATH and HETU_COMMANDS_REPLAY_PATH set to the seed, path and replayPath below\n${report}`, { cause })
      failure.stack = `Error: ${failure.message}\n${(cause.stack ?? '').split('\n').filter(line => line.startsWith('    at ')).join('\n')}`
      throw failure
    })
  })
})
