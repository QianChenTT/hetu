// The bench's fake core runs the same contract cases as the real parts (D-756), through the way a call takes past its
// grants. Its luoshu and storage are the SDK's memory ones. It models no history and of the lock only a window's clear,
// refusing the rest unmodelled
import { describe } from 'vitest'
import type { Provider } from '../../core/api/policy-jobs.ts'
import { luoshuCases } from '../../core/test/contract/luoshu.cases.ts'
import { storageCases } from '../../core/test/contract/storage.cases.ts'
import { FakeCore } from './fake-core.ts'

const through = (core: FakeCore): Provider => ({
  prepare: async () => ({ scope: {} }),
  perform: async call => {
    const reply = await core.provide(call)
    if (!reply.ok) throw reply.refusal
    return reply.result
  },
})

describe('the bench\'s storage', () => storageCases(async quotas => through(new FakeCore({ folder: 'empty', plugins: [] }, [], { quotas }))))

describe('the bench\'s luoshu', () => luoshuCases(async (names, pageSize) => {
  const core = new FakeCore({ folder: 'empty', plugins: [] }, [], { pageSize })
  for (const name of names) core.notes.set(name, name)
  return through(core)
}))
