import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { spaceFolder } from '../lib/space-folder.ts'
import { folders } from '../backend/plugins-manager/folders.ts'

describe('the folder of a space', () => {
  it('is dataDir, then the kind, then the space', () => {
    expect(spaceFolder('data', 'storage', 'search')).toBe(path.join('data', 'storage', 'search'))
    expect(spaceFolder('data', 'cache', 'window.editor')).toBe(path.join('data', 'cache', 'window.editor'))
  })

  it('is the folder the plugins manager clears for a plugin, the one definition of both layouts', () => {
    expect(folders.storage('data', 'search')).toBe(spaceFolder('data', 'storage', 'search'))
    expect(folders.cache('data', 'search')).toBe(spaceFolder('data', 'cache', 'search'))
  })
})
