import path from 'node:path'
import { packageHetu } from '../core/build/package.ts'

await packageHetu({ target: 'dir', locked: false, out: path.resolve('dist-package/driven') })
