import { appendFileSync } from 'node:fs'
import type { TestModule } from 'vitest/node'

// EP-23.3.6, a stopgap while the waits are fixed: on CI a failed e2e test runs once more, so one flake doesn't hold a
// merge, and every test that needed it is named here, so a test that keeps flaking still shows. Locally nothing retries.
// vitest's own `retry` does the retrying and its reporter hook gives the results, nothing else is built

// The parts of vitest's TestModule and TestCase this reads, so a test can hand in plain objects
type Attempt = { state: string; errors?: ReadonlyArray<{ message: string }> }
type Retryable = {
  fullName: string
  result(): { state: string }
  attempts(): ReadonlyArray<Attempt>
  diagnostic(): { retryCount: number } | undefined
}
type Module = { relativeModuleId: string; children: { allTests(): Iterable<Retryable> } }

export type RetryLine = { outcome: string; test: string; file: string; errors: string[] }

// An error stays on one line of at most 300 characters, so a long assertion diff can't flood the log or the summary
const ERROR_LENGTH = 300
const oneLine = (message: string) => {
  const flat = message.replace(/\s*\r?\n\s*/g, ' ').trim()
  return flat.length > ERROR_LENGTH ? `${flat.slice(0, ERROR_LENGTH - 1)}…` : flat
}

// The first error of a try is shown and the rest counted
const describeAttempt = (attempt: Attempt) => {
  const errors = attempt.errors ?? []
  const more = errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''
  const first = oneLine(errors[0]?.message ?? 'no message')
  return `${first.slice(0, ERROR_LENGTH - more.length)}${more}`
}

// One entry per test that was retried: its name, its file and the error of each failed try
export function retryLines(modules: ReadonlyArray<Module>): RetryLine[] {
  const lines: RetryLine[] = []
  for (const mod of modules) {
    for (const test of mod.children.allTests()) {
      if (!test.diagnostic()?.retryCount) continue
      lines.push({
        outcome: test.result().state === 'passed' ? 'retried and passed' : 'retried and failed again',
        test: test.fullName,
        file: mod.relativeModuleId,
        errors: test.attempts().filter(attempt => attempt.state === 'failed').map(describeAttempt),
      })
    }
  }
  return lines
}

const plain = (line: RetryLine) => `${line.outcome}: ${line.test} (${line.file}): ${line.errors.join(', then ')}`

// The job summary is Markdown, so what a test or an error says can't carry its own formatting
const escapeMarkdown = (text: string) => text.replace(/[\\`|*_<>[\]]/g, char => `\\${char}`)
export const summaryLines = (lines: RetryLine[]) => lines.map(line => `- ${escapeMarkdown(plain(line))}`)

export class RetryLog {
  onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    const lines = retryLines(modules)
    if (lines.length === 0) return
    for (const line of lines) console.log(plain(line))
    // The job summary on GitHub, a Markdown file the job appends to
    const summary = process.env.GITHUB_STEP_SUMMARY
    if (summary) appendFileSync(summary, `### Retried e2e tests\n\n${summaryLines(lines).join('\n')}\n`)
  }
}
