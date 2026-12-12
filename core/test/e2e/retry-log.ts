import { appendFileSync } from 'node:fs'
import type { TestModule } from 'vitest/node'
import { onCi } from '../waits.ts'

// EP-23.3.6, a stopgap while the waits are fixed: on CI a failed e2e test runs once more, so one flake doesn't hold a
// merge, and every test that needed it is named here, so a test that keeps flaking still shows. Locally nothing retries.
// vitest's own `retry` does the retrying and its reporter hook gives the results, nothing else is built

// The CI variable is read once, in waits.ts
export const retryFor = (env: NodeJS.ProcessEnv) => (onCi(env) ? 1 : 0)

const firstLine = (message: string) => message.split('\n')[0]

// One line per test that was retried: its name, its file and the error of each failed try
export function retryLines(modules: ReadonlyArray<TestModule>): string[] {
  const lines: string[] = []
  for (const mod of modules) {
    for (const test of mod.children.allTests()) {
      if (!test.diagnostic()?.retryCount) continue
      const errors = test.attempts()
        .filter(attempt => attempt.state === 'failed')
        .map(attempt => firstLine(attempt.errors?.[0]?.message ?? 'no message'))
      const outcome = test.result().state === 'passed' ? 'retried and passed' : 'retried and failed again'
      lines.push(`${outcome}: ${test.fullName} (${mod.relativeModuleId}): ${errors.join(', then ')}`)
    }
  }
  return lines
}

export class RetryLog {
  private readonly env: NodeJS.ProcessEnv
  private readonly print: (line: string) => void

  constructor(env: NodeJS.ProcessEnv = process.env, print: (line: string) => void = line => console.log(line)) {
    this.env = env
    this.print = print
  }

  onTestRunEnd(modules: ReadonlyArray<TestModule>) {
    const lines = retryLines(modules)
    if (lines.length === 0) return
    for (const line of lines) this.print(line)
    // The job summary on GitHub, a Markdown file the job appends to
    const summary = this.env.GITHUB_STEP_SUMMARY
    if (summary) appendFileSync(summary, `### Retried e2e tests\n\n${lines.map(line => `- ${line}`).join('\n')}\n`)
  }
}
