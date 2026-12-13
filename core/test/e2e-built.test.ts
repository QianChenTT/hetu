import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assertBuilt } from './e2e/built.ts'

// The check a run from the source makes before it starts Electron, which launches nothing

const made: string[] = []
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function appWith(main: string | undefined, built: boolean): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'hetu-built-'))
  made.push(dir)
  await writeFile(path.join(dir, 'package.json'), JSON.stringify(main === undefined ? {} : { main }))
  if (built && main !== undefined) {
    await mkdir(path.dirname(path.join(dir, main)), { recursive: true })
    await writeFile(path.join(dir, main), '')
  }
  return dir
}

describe('a run from the source needs its build first', () => {
  it('names the missing main file and the build command', async () => {
    const dir = await appWith('core/dist/main.js', false)
    const error = await assertBuilt(dir).then(() => null, (err: unknown) => err as Error)
    expect(error).toBeInstanceOf(Error)
    expect(error!.message).toContain(path.join(dir, 'core', 'dist', 'main.js'))
    expect(error!.message).toContain('npm run build:main')
  })

  it('passes when the main file is there', async () => {
    await expect(assertBuilt(await appWith('core/dist/main.js', true))).resolves.toBeUndefined()
  })

  it('names the build command when the folder has no package.json main', async () => {
    const error = await assertBuilt(await appWith(undefined, false)).then(() => null, (err: unknown) => err as Error)
    expect(error!.message).toContain('npm run build:main')
  })

  it('names the build command when the folder is not there', async () => {
    const error = await assertBuilt(path.join(tmpdir(), 'hetu-built-none')).then(() => null, (err: unknown) => err as Error)
    expect(error!.message).toContain('npm run build:main')
  })
})
