// What the scripts that generate a committed page share
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export type Generated = { root: string, file: string, command: string, page: string, problems: readonly string[], check: boolean }

// Write the page, or with check write nothing and fail when the file differs from it or there is a problem, listing each.
// Answers the exit code
export function writeOrCheck({ root, file, command, page, problems, check }: Generated): number {
  const target = path.join(root, file)
  if (check) {
    const stale = !existsSync(target) || readFileSync(target, 'utf8').replace(/\r\n/g, '\n') !== page
    if (stale) console.error(`${file} is stale: run ${command}`)
    for (const line of problems) console.error(line)
    return stale || problems.length ? 1 : 0
  }
  writeFileSync(target, page)
  console.log(`wrote ${file}, ${page.split('\n').length} lines`)
  for (const line of problems) console.log(line)
  return 0
}
