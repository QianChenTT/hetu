// Throwaway: packs once, then repeats one e2e file
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { executableIn, packageHetu } from '../core/build/package.ts'

const repo = path.join(import.meta.dirname, '..')
const [, , file, times, mode] = process.argv
const environment: NodeJS.ProcessEnv = { ...process.env }
if (mode === 'packed') {
  const { appOutDir } = await packageHetu({ target: 'dir', locked: false, out: path.join(repo, 'dist-package', 'driven') })
  environment.HETU_E2E_APP = executableIn(appOutDir)
}
let failed = 0
for (let run = 1; run <= Number(times); run++) {
  const ran = spawnSync(`npx vitest run --config test/e2e/vitest.config.ts ${file}`, { cwd: path.join(repo, 'core'), shell: true, stdio: 'inherit', env: environment })
  console.log(`RESULT ${mode} ${file} run ${run}/${times}: ${ran.status === 0 ? 'pass' : 'FAIL'}`)
  if (ran.status !== 0) failed++
}
console.log(`SUMMARY ${mode} ${file}: ${failed} failed of ${times}`)
