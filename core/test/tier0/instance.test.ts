// The wait a start ends on: every plugin the instance holds has started, so agree never reads a hetu short of one
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { pluginsStarted } from './instance.ts'
import type { Logged } from './log.ts'
import { publicMessage } from './public-report.ts'

const up = (plugin: string): Logged => ({ event: 'plugin.started', plugin })
const at = (ms: number) => ({ at: new Date(9_000).toISOString(), recordedAt: new Date(ms).toISOString() })

const starts = { worker: (id: string) => (id === 'mcp' ? 'no window seen' : 'its worker seen'), stoodStill: () => 12 }

describe('the wait for every plugin to have started', () => {
  let data = ''
  const write = async (records: readonly Logged[]) => writeFile(path.join(data, 'events', 'events-1.jsonl'), records.map(record => `${JSON.stringify(record)}\n`).join(''))
  beforeAll(async () => {
    data = await mkdtemp(path.join(os.tmpdir(), 'hetu-started-'))
    await mkdir(path.join(data, 'events'))
  })
  afterAll(() => rm(data, { recursive: true, force: true }))

  // core.ready is logged over a plugin whose start failed, so it says nothing of which plugins run
  it('fails naming each plugin that never started, in words a public log prints', async () => {
    await write([{ event: 'plugin.checked', plugin: 'links', ...at(100) }, { ...up('links'), ...at(8300) }, { event: 'plugin.crashed', plugin: 'file-explorer', reason: 'start-timeout' }, { event: 'core.ready' }])
    const failed: Error = await pluginsStarted(data, ['file-explorer', 'links', 'mcp'], [], starts, 100).then(() => new Error('passed'), (err: Error) => err)
    expect(failed.message).toBe('waited 0.1 s for every plugin to start, not started file-explorer - last logged crashed start-timeout - its worker seen, mcp - nothing logged - no window seen, the slowest of 1 starts took 8200 ms, this process stood still 12 ms at most')
    expect(publicMessage(`Error: ${failed.message}`)).toBe(failed.message)
  })

  it('says what was seen of each worker and how long this process stood still, of this launch alone', async () => {
    const before = [{ event: 'plugin.crashed', plugin: 'mcp', reason: 'start-timeout' }]
    await write([...before, { event: 'plugin.waiting', plugin: 'links', reason: 'dependency:luoshu:failed' }])
    const failed: Error = await pluginsStarted(data, ['links', 'mcp'], before, starts, 100).then(() => new Error('passed'), (err: Error) => err)
    expect(failed.message).toBe('waited 0.1 s for every plugin to start, not started links - last logged waiting dependency luoshu failed - its worker seen, mcp - nothing logged - no window seen, no start timed, this process stood still 12 ms at most')
    expect(publicMessage(`Error: ${failed.message}`)).toBe(failed.message)
  })

  it('counts only a start logged since the launch, so a restart waits for its own', async () => {
    const before = [up('links')]
    await write(before)
    await expect(pluginsStarted(data, ['links'], before, starts, 100)).rejects.toThrow('not started links')
    await write([...before, up('links')])
    await pluginsStarted(data, ['links'], before, starts, 100)
  })
})
