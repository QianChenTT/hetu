import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

const manifest = z.object({ main: z.string() })

// Throws a plain error when the app folder's main file is not built. Electron shows a modal error dialog on the desktop
// for a missing main, which fail-fast.cjs can't catch because it loads after main is found
export async function assertBuilt(app: string): Promise<void> {
  const missing = (what: string) => new Error(`${what}, run npm run build:main first`)
  let main: string
  try {
    main = path.resolve(app, manifest.parse(JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'))).main)
  } catch {
    throw missing(`${path.join(app, 'package.json')} names no main file to start`)
  }
  if (!(await stat(main).then(() => true, () => false))) throw missing(`${main} is missing`)
}
