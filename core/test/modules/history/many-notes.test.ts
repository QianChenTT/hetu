import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BLOBS_AT_ONCE } from '../../../backend/providers/history/history.ts'
import { findProgram } from '../../../lib/clean-env.ts'
import { CORE_ANSWER, LONG_TEST_BODY, SETTLED } from '../../waits.ts'
import { ask, cleanup, logOf, place, started, type Place } from './helpers.ts'

const onWindows = process.platform === 'win32'
const landed = { commit: expect.stringMatching(/^[0-9a-f]{40}$/) }

let where: Place

beforeEach(async () => {
  where = await place()
})

afterEach(cleanup)

// Notes named so that their order in a call is not the order of their names, each with its text
async function notes(count: number, text: (at: number) => string): Promise<string[]> {
  const names = Array.from({ length: count }, (_, at) => `${count - at}.md`)
  await Promise.all(names.map((name, at) => writeFile(path.join(where.notes, name), text(at))))
  return names
}

it('keeps each note\'s own text in a commit of many, two with one text, an empty one and one that is gone among them', async () => {
  const texts = Array.from({ length: 2 * BLOBS_AT_ONCE + 3 }, (_, at) => at === 1 ? 'text 0' : at === 5 ? '' : `text ${at}`)
  const names = await notes(texts.length, at => texts[at]!)
  await rm(path.join(where.notes, names[3]!))
  const history = await started(where)
  const { commit } = await ask(history, 'history.commit', { paths: names, message: 'many' }) as { commit: string }
  const read = await Promise.all(names.map(name => ask(history, 'history.read', { path: name, commit })))
  expect(read).toEqual(texts.map((text, at) => at === 3 ? { refused: { code: 'not-found' } } : expect.objectContaining({ text })))
}, LONG_TEST_BODY)

// A script stands in for git and holds each hash-object at work while the file hold is there. As Git for Windows does,
// it starts the work as a child, which goes on when the script is ended
describe.skipIf(onWindows)('the gits that store a commit\'s notes', () => {
  const at = (...names: string[]) => path.join(where.base, ...names)
  // The hash-objects at work now, each by its process, and how many were at work as each started
  const working = () => readdir(at('work'))
  const counts = async () => (await readFile(at('counts'), 'utf8')).trim().split('\n').map(Number)
  const allAtWork = () => expect.poll(async () => (await working()).length, { timeout: CORE_ANSWER }).toBe(BLOBS_AT_ONCE)
  const letGo = () => rm(at('hold'))

  async function held() {
    const real = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
    for (const name of ['bin', 'work', 'go', 'small']) await mkdir(at(name))
    await writeFile(at('hold'), '')
    await writeFile(at('bin', 'git'), `#!/bin/sh
case " $* " in
  *' hash-object '*)
    : > '${at('small')}'/$$
    /bin/sh -c 'cd "${where.base}"; : > work/$$; /bin/ls work | /usr/bin/wc -l >> counts; /bin/cat > in.$$
if /usr/bin/grep -q "^bad" in.$$; then /bin/rm work/$$; exit 3; fi
while [ -e hold ] && [ ! -e go/$$ ]; do /bin/sleep 0.02; done
"${real}" "$@" < in.$$; code=$?; /bin/rm -f work/$$; exit $code' git "$@"
    exit $?;;
esac
exec '${real}' "$@"
`, { mode: 0o755 })
    return started(where, { path: at('bin'), leftMs: SETTLED })
  }

  it(`are ${BLOBS_AT_ONCE} at once and never more`, async () => {
    const history = await held()
    const names = await notes(3 * BLOBS_AT_ONCE, n => `text ${n}`)
    const going = ask(history, 'history.commit', { paths: names, message: 'many' })
    await allAtWork()
    await letGo()
    expect(await going).toEqual(landed)
    const seen = await counts()
    expect(seen).toHaveLength(names.length)
    expect(Math.max(...seen)).toBe(BLOBS_AT_ONCE)
  }, LONG_TEST_BODY)

  it('are all over before a commit is refused for one that failed, with none started since and nothing committed', async () => {
    const history = await held()
    const names = await notes(3 * BLOBS_AT_ONCE, n => n === 2 ? 'bad' : `text ${n}`)
    let left: string[] | null = null
    const going = ask(history, 'history.commit', { paths: names, message: 'many' }).then(async answer => {
      left = await working()
      return answer
    })
    await expect.poll(async () => [(await counts()).length, (await working()).length], { timeout: CORE_ANSWER }).toEqual([BLOBS_AT_ONCE, BLOBS_AT_ONCE - 1])
    await Promise.race([going, new Promise(resolve => setTimeout(resolve, 300))]) // nothing tells that the commit waits, and one that doesn't answers by then
    expect(left).toBeNull()
    await letGo()
    expect(await going).toEqual({ refused: expect.objectContaining({ message: expect.stringMatching(/^git hash-object ended with 3/) }) })
    expect(left).toEqual([])
    expect(await counts()).toHaveLength(BLOBS_AT_ONCE)
    expect(await logOf(history, names[0]!)).toEqual([])
    await writeFile(path.join(where.notes, names[2]!), 'good')
    expect(await ask(history, 'history.commit', { paths: names, message: 'again' })).toEqual(landed)
  }, LONG_TEST_BODY)

  it('are all cut off by a close, and the next commit waits for each of them', async () => {
    const history = await held()
    const names = await notes(3 * BLOBS_AT_ONCE, n => `text ${n}`)
    const going = ask(history, 'history.commit', { paths: names, message: 'cut' })
    await allAtWork()
    history.close()
    expect(await going).toHaveProperty('refused')
    const small = await readdir(at('small'))
    expect(small).toHaveLength(BLOBS_AT_ONCE)
    for (const pid of small) expect(() => process.kill(Number(pid), 0)).toThrow(/ESRCH/)
    await history.start(where.dataDir)
    history.role.open({ folder: where.notes, dataDir: where.dataDir, installDir: where.installDir })
    const [last, first, ...others] = await working()
    expect(others).toHaveLength(BLOBS_AT_ONCE - 2)
    // Asked once one of them is over, so a wait that ends with the first shows too
    await writeFile(at('go', first!), '')
    await expect.poll(async () => (await working()).length, { timeout: CORE_ANSWER }).toBe(BLOBS_AT_ONCE - 1)
    const next = ask(history, 'history.commit', { paths: names, message: 'next' })
    for (const pid of others) await writeFile(at('go', pid), '')
    await expect.poll(working, { timeout: CORE_ANSWER }).toEqual([last])
    await Promise.race([next, new Promise(resolve => setTimeout(resolve, 300))]) // nothing tells that the commit waits, and one that doesn't has its gits at work by then
    expect(await working()).toEqual([last])
    expect(await counts()).toHaveLength(BLOBS_AT_ONCE)
    await letGo()
    expect(await next).toEqual(landed)
    expect(await logOf(history, names[0]!)).toMatchObject([{ message: 'next' }])
  }, LONG_TEST_BODY)
})
