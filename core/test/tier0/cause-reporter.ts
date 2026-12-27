// vitest's JSON report leaves out an error's cause, so this reporter puts each failed test's causes in its meta, which
// the report keeps, for public-report.ts to print
import type { TestCase } from 'vitest/node'

// The arguments that have vitest write the report a public log is printed from, into file
export const publicReporters = (file: string) => ['--reporter=json', `--reporter=${import.meta.filename.replaceAll('\\', '/')}`, `--outputFile=${file}`]

export default class CauseReporter {
  onTestCaseResult(test: TestCase): void {
    const causes = (test.result().errors ?? []).map(error => (error.cause as { message?: string } | undefined)?.message ?? null)
    if (causes.some(cause => cause !== null)) Object.assign(test.meta(), { causes })
  }
}
