import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { onTestFinished } from 'vitest'

// A new folder removed once the running test ends, after its afterEach hooks, so never for one made in beforeAll or at
// the top of a file. retry is for a folder something may still hold for a moment
export async function tempDir(prefix: string, { under = tmpdir(), retry = false } = {}): Promise<string> {
  const dir = await mkdtemp(path.join(under, prefix))
  onTestFinished(() => rm(dir, { recursive: true, force: true, ...(retry ? { maxRetries: 5, retryDelay: 100 } : {}) }))
  return dir
}
