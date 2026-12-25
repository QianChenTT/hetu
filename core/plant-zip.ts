import { mkdtemp, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { makeZip } from './test/zip-maker.ts'
import { unpackZip } from './backend/plugins-manager/unpack.ts'
const bytes = makeZip([{ name: 'none/plugin.json', data: Buffer.from('{}') }])
const dir = await mkdtemp(path.join(tmpdir(), 'z-'))
console.log(await unpackZip(bytes, dir), await readdir(dir))
if (process.argv[2]) await writeFile(process.argv[2], bytes)
