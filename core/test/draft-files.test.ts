import { expect, it } from 'vitest'
import { draftKey, LIST } from '../frontend/editor/drafts.ts'
import { OLD_LIST, OLD_OWNER } from '../frontend/editor/old-drafts.ts'
import { fileOf } from '../backend/providers/storage/store.ts'
import { isAnyDraft, isKeptDraft } from './draft-files.ts'

it('a draft counts as kept once its file has its own name, not while it is written beside it', async () => {
  const file = fileOf(await draftKey({ folder: 'id-work', path: 'a.md' }))
  expect(isKeptDraft(file)).toBe(true)
  const temp = `${file}.04c0bb53-29ed-49e6-87ea-8e387b6e713c.tmp`
  expect(isKeptDraft(temp)).toBe(false)
  expect([file, temp].every(isAnyDraft)).toBe(true)
  for (const key of [LIST, OLD_LIST, OLD_OWNER]) expect(isAnyDraft(fileOf(key))).toBe(false)
})
