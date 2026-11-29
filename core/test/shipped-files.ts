import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'

// The shipped files every check reads: what hetu runs, not its tests, build tooling or the SDK's testing and build
// helpers. Each check names the kinds it reads, where ts takes .tsx with it. from: 'core' gives paths from core/ instead
// of the repo. root is another tree to walk, which a test plants files in

export type Kind = 'ts' | 'js' | 'css' | 'html' | 'md' | 'json'

const repo = path.join(import.meta.dirname, '..', '..')
const roots = ['core/api', 'core/lib', 'core/sdk', 'core/frontend', 'core/backend']
const posix = (file: string) => file.split(path.sep).join('/')

type Options = { kinds: readonly Kind[], from?: 'core', root?: string }

export function shippedFiles({ kinds, from, root = repo }: Options): string[] {
  const kind = new RegExp(`\\.(${kinds.map(each => (each === 'ts' ? 'tsx?' : each)).join('|')})$`)
  const files: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === 'test' || name === 'testing') continue
      const full = path.join(dir, name)
      if (statSync(full).isDirectory()) walk(full)
      else if (kind.test(name) && !/\.(test|d)\.tsx?$/.test(name)) files.push(posix(path.relative(root, full)))
    }
  }
  for (const dir of roots) walk(path.join(root, dir))
  const shipped = files.filter(file => !file.startsWith('core/sdk/build/'))
  return (from === 'core' ? shipped.map(file => file.slice('core/'.length)) : shipped).sort()
}
