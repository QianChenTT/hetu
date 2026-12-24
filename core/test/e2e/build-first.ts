import { execFileSync } from 'node:child_process'
import path from 'node:path'

// Every e2e test starts the built app, core/dist/main.js, and vitest run by itself builds none, so a fresh worktree has
// none and an older build would be tested as if it were the code. The build runs once here, before any test, and a failed
// build ends the run in text. A run of a packed build skips it, since test:e2e:packaged builds before it packs
export default function setup(): void {
  if (process.env.HETU_E2E_APP !== undefined) return
  const repo = path.join(import.meta.dirname, '..', '..', '..')
  execFileSync(process.execPath, [path.join(repo, 'core', 'build', 'main.ts')], { cwd: repo, stdio: 'inherit' })
}
