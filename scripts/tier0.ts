// Tier 0: packs the driven build and stamps what it was packed from, or with --reuse keeps the one packed if nothing
// but core/test changed since, says which build it drives, then runs tier 0's real tests on it with the shipped plugin
// zip, each instance's record under one run folder. Arguments after the options go to vitest, a test file's name among
// them. With --public-log vitest's own output stays in the run folder and public-report.ts prints each test and each
// failure's message, no line of it a command to GitHub, and a skipped test fails the run. A GitHub runner far slower than usual ends the
// run before anything is tested, with one failure saying so
import { spawnSync } from 'node:child_process'
import { closeSync, openSync } from 'node:fs'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { packageHetu } from '../core/build/package.ts'
import type { RunRecord } from '../core/test/tier0/instance.ts'
import { passArgs, type Pass } from '../core/test/tier0/passes.ts'
import { publicReporters } from '../core/test/tier0/cause-reporter.ts'
import { publicReport, startLine, timingLines } from '../core/test/tier0/public-report.ts'
import { buildLine, checkReuse, readBuildStamp, stampBuild, treeState } from '../core/test/tier0/provenance.ts'
import { slowRunnerReason } from '../core/test/tier0/speed.ts'

const repo = path.join(import.meta.dirname, '..')
const args = process.argv.slice(2)
const reuse = args.includes('--reuse')
const publicLog = args.includes('--public-log')
const forVitest = args.filter(arg => arg !== '--reuse' && arg !== '--public-log')
const out = path.join(repo, 'dist-package', 'driven')
if (reuse) {
  const stamp = await readBuildStamp(out)
  checkReuse(stamp, treeState(repo))
  console.log(buildLine(stamp, true))
} else {
  // Read before the pack, which reads the tree as it is then
  const tree = treeState(repo)
  let stagedSeconds = 0
  await packageHetu({ target: 'dir', locked: false, out }, () => { stagedSeconds = process.uptime() })
  if (stagedSeconds === 0) throw new Error('the pack never said its first stage was done, so the runner was not timed')
  console.log(`tier 0: built up to electron-builder in ${stagedSeconds.toFixed(1)} s`)
  const slow = slowRunnerReason(stagedSeconds, process.platform, process.env)
  if (slow !== null) {
    console.log(`::error::${slow}`)
    process.exit(1)
  }
  const stamp = await stampBuild(out, repo, false)
  if (stamp.inputs !== tree.inputs) throw new Error('the tree changed while it was packed: pack again')
  console.log(buildLine(stamp, false))
}
const run = path.join(repo, 'dist-package', 'tier0', new Date().toISOString().replace(/[:.]/g, '-'))
await mkdir(run, { recursive: true })
console.log(`tier 0 run folder: ${run}`)
// Node runs vitest's own entry, with no shell between, so an argument reaches vitest as it was given, but for a report
// file, named per pass. The timing file runs after the rest, alone, and a filter matching no file of a pass passes
// that pass
const pass = (name: Pass, more: readonly string[] = [], out: 'inherit' | number = 'inherit') => spawnSync(process.execPath, [path.join(repo, 'node_modules', 'vitest', 'vitest.mjs'), 'run', '--config', 'test/tier0/vitest.config.ts', '--passWithNoTests', ...passArgs([...forVitest, ...more], name)], {
  cwd: path.join(repo, 'core'),
  stdio: ['inherit', out, out],
  env: { ...process.env, HETU_TIER0_RUN: run, ...(name === 'timing' ? { HETU_TIER0_TIMING: '1' } : {}) },
}).status ?? 1

// Naming the reporters keeps vitest from adding its GitHub one, which writes failures to the run page
async function publicPass(name: Pass): Promise<number> {
  const log = openSync(path.join(run, `vitest.${name}.log`), 'w')
  const status = pass(name, publicReporters(path.join(run, 'report.json')), log)
  closeSync(log)
  console.log(`tier 0, ${name} pass: vitest ended with ${status}`)
  const text = await readFile(path.join(run, `report.${name}.json`), 'utf8').catch(() => null)
  if (text === null) {
    console.log('vitest wrote no report')
    return 1
  }
  const { lines, problems } = publicReport(JSON.parse(text), name === 'timing')
  console.log(lines.join('\n'))
  if (name === 'main') {
    const records = await Promise.all((await readdir(run)).map(folder => readFile(path.join(run, folder, 'record.json'), 'utf8').then(text => JSON.parse(text) as Pick<RunRecord, 'starts'>).catch(() => null)))
    console.log(startLine(records.flatMap(record => record?.starts ?? [])))
  }
  if (name === 'timing') {
    const records = (await readdir(run)).filter(file => /^timing-\d+\.json$/.test(file))
    if (records.length === 0) problems.push('no timing record was written')
    for (const file of records) {
      const record = JSON.parse(await readFile(path.join(run, file), 'utf8'))
      console.log(timingLines(record).join('\n'))
      if (record.skipped !== undefined) problems.push(record.skipped)
    }
  }
  for (const problem of problems) console.log(`problem: ${problem}`)
  return status !== 0 ? status : problems.length > 0 ? 1 : 0
}
const statuses = publicLog ? [await publicPass('main'), await publicPass('timing')] : [pass('main'), pass('timing')]
process.exit(statuses.find(status => status !== 0) ?? 0)
