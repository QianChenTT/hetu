import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

// The look's sheet, the one file hetu's windows and each plugin's build take. How it draws is end to end

const core = path.join(import.meta.dirname, '..')
const read = (...at: string[]) => readFile(path.join(core, ...at), 'utf8')

describe('the look’s sheet', () => {
  it('is the one the gallery shows, byte for byte', async () => {
    expect(await read('sdk', 'hetu.css')).toBe(await read('..', 'docs', 'hetu.css'))
  })

  it('is exported by the SDK', async () => {
    expect((JSON.parse(await read('sdk', 'package.json')) as { exports: Record<string, string> }).exports['./hetu.css']).toBe('./hetu.css')
  })
})
