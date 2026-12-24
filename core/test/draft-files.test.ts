import { expect, it } from 'vitest'
import { draftKey } from '../frontend/editor/drafts.ts'
import { fileOf } from '../backend/providers/storage/store.ts'
import { isAnyDraft, isKeptDraft } from './draft-files.ts'

it('a draft counts as kept once its file has its own name, not while it is written beside it', async () => {
  const file = fileOf(await draftKey('a.md'))
  expect(isKeptDraft(file)).toBe(true)
  const temp = `${file}.04c0bb53-29ed-49e6-87ea-8e387b6e713c.tmp`
  expect(isKeptDraft(temp)).toBe(false)
  expect([file, temp].every(isAnyDraft)).toBe(true)
  expect(isKeptDraft(fileOf('listedDrafts'))).toBe(false)
})
