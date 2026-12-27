import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inspect, promisify } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { findProgram } from '../../../lib/clean-env.ts'
import type { Caller } from '../../../api/envelope.ts'
import type { Call } from '../../../api/policy-jobs.ts'
import { createHistory, type History } from '../../../backend/providers/history/history.ts'
import { CORE_ANSWER, LONG_TEST_BODY, SETTLED } from '../../waits.ts'
import { ask, callOf, cleanup, commitOf, editor, git, logOf, place, started, type Place } from './helpers.ts'

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const onWindows = process.platform === 'win32'
const exists = (file: string) => stat(file).then(() => true, () => false)
const note = (where: Place, name: string, content: string | Buffer) => writeFile(path.join(where.notes, ...name.split('/')), content)

let where: Place

beforeEach(async () => {
  where = await place()
  await mkdir(path.join(where.notes, 'journal'))
  await note(where, 'a.md', 'note a')
  await note(where, 'journal/b.md', 'note b')
})

afterEach(cleanup)

async function repoDir(): Promise<string> {
  const home = path.join(where.dataDir, 'host', 'history')
  return path.join(home, (await readdir(home)).find(name => /^[0-9a-f]{16}$/.test(name))!, 'shadow.git')
}

describe('before it can serve', () => {
  it('answers unavailable until it has started and a notes folder is picked', async () => {
    const history = createHistory()
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual({ refused: { code: 'unavailable' } })
    await history.start(where.dataDir)
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual({ refused: { code: 'unavailable' } })
    history.role.open({ folder: null, dataDir: where.dataDir, installDir: where.installDir })
    expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'x' })).toEqual({ refused: { code: 'unavailable' } })
    history.role.open({ folder: where.notes, dataDir: where.dataDir, installDir: where.installDir })
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual({ commits: [] })
  })

  it('throws at start with no git on the path, so it reads as failed, and never takes one inside the data folder', async () => {
    await expect(createHistory({ path: '' }).start(where.dataDir)).rejects.toThrow(/git/)
    await expect(createHistory({ path: where.notes }).start(where.dataDir)).rejects.toThrow(/git/)
    const real = await findProgram('git', { path: process.env.PATH, outside: [] })
    expect(real).not.toBeNull()
    // The whole of the real git's folder taken as the data folder: every git on that path lies inside it
    await expect(createHistory({ path: path.dirname(real!) }).start(path.dirname(real!))).rejects.toThrow(/git/)
  })

  it('answers unavailable when the only git lies inside the notes folder picked', async () => {
    const real = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
    const history = createHistory({ path: path.dirname(real) })
    await history.start(where.dataDir)
    history.role.open({ folder: path.dirname(real), dataDir: where.dataDir, installDir: where.installDir })
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual({ refused: { code: 'unavailable' } })
  })
})

describe('a commit', () => {
  it('records a note as it is now, lists it and reads it back with the hash of its bytes', async () => {
    const history = await started(where)
    const commit = await commitOf(history, ['a.md'], 'first save')
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    const log = await logOf(history, 'a.md')
    expect(log).toEqual([{ commit, author: 'git', committer: 'git', date: expect.stringMatching(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d/), message: 'first save' }])
    expect(await ask(history, 'history.read', { path: 'a.md', commit })).toEqual({ text: 'note a', version: sha256('note a') })
  })

  // History hands git no path to open: the note's bytes go in on stdin and its path is only an entry in the index. So a
  // path past Windows' 260 characters needs no long path setting, and this holds that it commits and reads back
  it('commits a note whose path is over 260 characters, lists it and reads it back', async () => {
    const folders = ['one', 'two', 'three'].map(name => `${name}-${'d'.repeat(90)}`)
    const name = [...folders, 'deep note.md'].join('/')
    expect(name.length).toBeGreaterThan(260)
    await mkdir(path.join(where.notes, ...folders), { recursive: true })
    await note(where, name, 'a note far down')
    // Shows the path is long on disk too, not only as the index entry
    expect(path.join(where.notes, ...name.split('/')).length).toBeGreaterThan(300)
    const history = await started(where)
    const commit = await commitOf(history, [name], 'deep')
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    expect(await logOf(history, name)).toMatchObject([{ commit, message: 'deep' }])
    expect(await ask(history, 'history.read', { path: name, commit })).toEqual({ text: 'a note far down', version: sha256('a note far down') })
  })

  it('answers null and writes nothing when the notes hold nothing the last commit doesn\'t', async () => {
    const history = await started(where)
    const first = await commitOf(history, ['a.md'])
    expect(await commitOf(history, ['a.md'], 'again')).toBeNull()
    expect((await logOf(history, 'a.md')).map(entry => entry.commit)).toEqual([first])
  })

  // Three commits, three logs and two reads, each running git, took up to 3.9 s on a shared Windows runner
  it('lists a note\'s commits newest first, only those that changed it, and keeps every old version readable', async () => {
    const history = await started(where)
    const first = await commitOf(history, ['a.md', 'journal/b.md'], 'both')
    await note(where, 'a.md', 'note a, edited')
    const second = await commitOf(history, ['a.md'], 'a again')
    await note(where, 'journal/b.md', 'note b, edited')
    const third = await commitOf(history, ['journal/b.md'], 'b again')
    expect((await logOf(history, 'a.md')).map(entry => [entry.commit, entry.message])).toEqual([[second, 'a again'], [first, 'both']])
    expect((await logOf(history, 'journal/b.md')).map(entry => entry.commit)).toEqual([third, first])
    expect((await logOf(history, 'a.md', 1)).map(entry => entry.commit)).toEqual([second])
    expect(await ask(history, 'history.read', { path: 'a.md', commit: first })).toMatchObject({ text: 'note a' })
    expect(await ask(history, 'history.read', { path: 'a.md', commit: third })).toMatchObject({ text: 'note a, edited' })
  }, 20_000)

  it('records a note that is gone as removed, and one never there as nothing', async () => {
    const history = await started(where)
    const first = await commitOf(history, ['a.md'])
    await rm(path.join(where.notes, 'a.md'))
    const second = await commitOf(history, ['a.md'], 'removed')
    expect(second).toMatch(/^[0-9a-f]{40}$/)
    expect(await ask(history, 'history.read', { path: 'a.md', commit: second })).toEqual({ refused: { code: 'not-found' } })
    expect(await ask(history, 'history.read', { path: 'a.md', commit: first })).toMatchObject({ text: 'note a' })
    expect(await commitOf(history, ['never.md'], 'nothing')).toBeNull()
  })

  it('stores the bytes exactly, whatever line endings, marks or attribute files the notes folder holds', async () => {
    const history = await started(where)
    await note(where, '.gitattributes', '* text eol=crlf working-tree-encoding=UTF-16 filter=plant ident\n')
    await note(where, '.gitignore', '*\n')
    const bytes = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('line one\r\nline two\n$Id$\n')])
    await note(where, 'endings.md', bytes)
    const commit = await commitOf(history, ['endings.md'])
    const read = await ask(history, 'history.read', { path: 'endings.md', commit }) as { text: string, version: string }
    expect(read.version).toBe(sha256(bytes))
    expect(Buffer.from(read.text, 'utf8').equals(bytes)).toBe(true)
  })

  it('stores a file that isn\'t text exactly and refuses to read it back as text', async () => {
    const history = await started(where)
    await note(where, 'image.bin', Buffer.from([0xff, 0xfe, 0x00, 0xc3, 0x28]))
    const commit = await commitOf(history, ['image.bin'])
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    expect(await ask(history, 'history.read', { path: 'image.bin', commit })).toEqual({ refused: { code: 'failed', reason: 'not-text' } })
  })

  it('refuses a file over the cap and commits none of the call', async () => {
    const history = await started(where, { fileBytes: 64 })
    await note(where, 'big.md', 'x'.repeat(65))
    expect(await ask(history, 'history.commit', { paths: ['a.md', 'big.md'], message: 'x' })).toEqual({ refused: { code: 'failed', reason: 'too-large' } })
    expect(await logOf(history, 'a.md')).toEqual([])
    expect(await commitOf(history, ['a.md'])).toMatch(/^[0-9a-f]{40}$/)
  })

  // Each note under the file cap, all of them together past the commit's
  it('refuses a commit whose notes together are past the cap on one commit, and commits none of it', async () => {
    const history = await started(where, { fileBytes: 64, commitBytes: 100 })
    await note(where, 'one.md', 'x'.repeat(60))
    await note(where, 'two.md', 'y'.repeat(60))
    expect(await ask(history, 'history.commit', { paths: ['one.md', 'two.md'], message: 'x' })).toEqual({ refused: { code: 'failed', reason: 'too-large' } })
    expect(await logOf(history, 'one.md')).toEqual([])
    expect(await commitOf(history, ['one.md'])).toMatch(/^[0-9a-f]{40}$/)
  })

  it('matches a path as it is written, so a name with a bracket lists only its own commits', async () => {
    const history = await started(where)
    await note(where, 'b.md', 'note b')
    await note(where, '[ab].md', 'a note whose name is a pattern')
    const plain = await commitOf(history, ['a.md', 'b.md'], 'plain names')
    const bracket = await commitOf(history, ['[ab].md'], 'the bracket name')
    expect((await logOf(history, '[ab].md')).map(entry => entry.commit)).toEqual([bracket])
    expect((await logOf(history, 'a.md')).map(entry => entry.commit)).toEqual([plain])
    expect(await ask(history, 'history.read', { path: '[ab].md', commit: bracket })).toMatchObject({ text: 'a note whose name is a pattern' })
    expect(await ask(history, 'history.read', { path: '[ab].md', commit: plain })).toEqual({ refused: { code: 'not-found' } })
  })

  it('takes a folder where a note was and a note where a folder was', async () => {
    const history = await started(where)
    await note(where, 'x', 'a note named x')
    await commitOf(history, ['x'], 'x as a note')
    await rm(path.join(where.notes, 'x'))
    await mkdir(path.join(where.notes, 'x'))
    await note(where, 'x/y.md', 'a note under x')
    const second = await commitOf(history, ['x', 'x/y.md'], 'x as a folder')
    expect(await ask(history, 'history.read', { path: 'x/y.md', commit: second })).toMatchObject({ text: 'a note under x' })
    await rm(path.join(where.notes, 'x'), { recursive: true })
    await note(where, 'x', 'a note again')
    const third = await commitOf(history, ['x/y.md', 'x'], 'x as a note again')
    expect(await ask(history, 'history.read', { path: 'x', commit: third })).toMatchObject({ text: 'a note again' })
  })

  it('lets a note under a new folder replace the note that had the folder\'s name, without the old note being named', async () => {
    const history = await started(where)
    await note(where, 'x', 'a note named x')
    const first = await commitOf(history, ['x'], 'x as a note')
    await rm(path.join(where.notes, 'x'))
    await mkdir(path.join(where.notes, 'x'))
    await note(where, 'x/y.md', 'a note under x')
    const second = await commitOf(history, ['x/y.md'], 'only the new note')
    expect(second).toMatch(/^[0-9a-f]{40}$/)
    expect(await ask(history, 'history.read', { path: 'x/y.md', commit: second })).toMatchObject({ text: 'a note under x' })
    expect(await ask(history, 'history.read', { path: 'x', commit: second })).toEqual({ refused: { code: 'not-found' } })
    expect(await ask(history, 'history.read', { path: 'x', commit: first })).toMatchObject({ text: 'a note named x' })
    // And back: a note named x again, with only x named
    await rm(path.join(where.notes, 'x'), { recursive: true })
    await note(where, 'x', 'a note again')
    const third = await commitOf(history, ['x'], 'only the note')
    expect(await ask(history, 'history.read', { path: 'x', commit: third })).toMatchObject({ text: 'a note again' })
    expect(await ask(history, 'history.read', { path: 'x/y.md', commit: third })).toEqual({ refused: { code: 'not-found' } })
  })

  it('names the caller as the committer and the client the call was made for as the author', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'], 'by the plugin')
    await note(where, 'a.md', 'edited for an agent')
    await commitOf(history, ['a.md'], 'for an agent', { onBehalf: 'https://agent.example/client <evil@example.com>\nSigned-off-by: x' })
    await note(where, 'a.md', 'edited in the window')
    await commitOf(history, ['a.md'], 'in the window', { caller: editor })
    const log = await logOf(history, 'a.md')
    expect(log.map(entry => [entry.author, entry.committer])).toEqual([
      ['window.editor', 'window.editor'],
      ['https://agent.example/client evil@example.com Signed-off-by: x', 'git'],
      ['git', 'git'],
    ])
  })

  it('names the root plugin as the committer and the field as the author on a chain that carries a pair', async () => {
    const history = await started(where)
    const mcp: Caller = { kind: 'plugin', id: 'mcp', half: 'worker', incarnation: 1 }
    const handler: Caller = { kind: 'plugin', id: 'mcp-http-handler', half: 'host', incarnation: 1 }
    await commitOf(history, ['a.md'], 'for a client', { caller: mcp, root: handler, onBehalf: 'claude-code#1' })
    expect((await logOf(history, 'a.md')).map(entry => [entry.author, entry.committer])).toEqual([['claude-code#1', 'mcp-http-handler']])
  })

  it('names the plugin that made the call as the committer under a window root, with the onBehalf the window set as the author', async () => {
    const history = await started(where)
    const marker: Caller = { kind: 'plugin', id: 'marker', half: 'worker', incarnation: 1 }
    await commitOf(history, ['a.md'], 'bolded', { caller: marker, root: editor, onBehalf: 'the human' })
    await note(where, 'a.md', 'edited again')
    await commitOf(history, ['a.md'], 'saved', { caller: marker, root: editor })
    expect((await logOf(history, 'a.md')).map(entry => [entry.author, entry.committer])).toEqual([
      ['marker', 'marker'], ['the human', 'marker'],
    ])
  })

  it('names the caller on a chain under a plugin root that carries no pair, as before', async () => {
    const history = await started(where)
    const beta: Caller = { kind: 'plugin', id: 'beta', half: 'worker', incarnation: 1 }
    await commitOf(history, ['a.md'], 'through git', { caller: git, root: beta })
    expect((await logOf(history, 'a.md')).map(entry => [entry.author, entry.committer])).toEqual([['git', 'git']])
  })

  it('falls back to the caller when the label holds nothing a name may', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'], 'odd label', { onBehalf: '<>' })
    expect((await logOf(history, 'a.md'))[0].author).toBe('git')
  })

  it('keeps the message as written, several lines and a leading dash included', async () => {
    const history = await started(where)
    const message = '--amend looks like a flag\n\nbody line one\nbody line two'
    await commitOf(history, ['a.md'], message)
    expect((await logOf(history, 'a.md'))[0].message).toBe(message)
  })

  it('takes a path once when it is named twice', async () => {
    const history = await started(where)
    const commit = await commitOf(history, ['a.md', 'a.md', 'journal/b.md'])
    expect(commit).toMatch(/^[0-9a-f]{40}$/)
    expect(await logOf(history, 'a.md')).toHaveLength(1)
  })

  // Eight commits in turn, then a log and a read of each, all running git, took 3 to 4.5 s on a shared Windows runner
  // and once 5.6 s, past vitest's 5 s
  it('runs commits one at a time, so many at once all land', async () => {
    const history = await started(where)
    const names = Array.from({ length: 8 }, (_, i) => `n${i}.md`)
    for (const name of names) await note(where, name, `note ${name}`)
    const commits = await Promise.all(names.map(name => commitOf(history, [name], `save ${name}`)))
    expect(new Set(commits).size).toBe(8)
    for (const [i, name] of names.entries()) {
      expect((await logOf(history, name)).map(entry => entry.commit)).toEqual([commits[i]])
      expect(await ask(history, 'history.read', { path: name, commit: commits[i] })).toMatchObject({ text: `note ${name}` })
    }
  }, 30_000)
})

describe('the paths it takes', () => {
  it('prepares the canonical path, which the gate then judges', async () => {
    const history = await started(where)
    const prepared = await history.provider.prepare(callOf('history.commit', { paths: ['journal/b.md', 'a.md'], message: 'x' }))
    expect(prepared).toEqual({ scope: { paths: ['journal/b.md', 'a.md'] } })
    const call = callOf('history.log', { path: onWindows ? 'JOURNAL/B.MD' : 'journal/b.md' })
    expect(await history.provider.prepare(call)).toEqual({ scope: { paths: ['journal/b.md'] } })
    history.provider.release?.(call, { scope: { paths: ['journal/b.md'] } })
  })

  it.each([
    ['.git/config', 'not-granted'],
    ['journal/.git/config', 'not-granted'],
    ['../outside.md', 'invalid'],
    ['/etc/passwd', 'invalid'],
    ['journal\\b.md', 'invalid'],
    ['a.md:stream', 'invalid'],
    ['con', 'invalid'],
  ])('refuses %s in prepare, before git or the disk hears of it', async (bad, code) => {
    const history = await started(where)
    await mkdir(path.join(where.notes, '.git'))
    await mkdir(path.join(where.notes, 'journal', '.git'))
    await writeFile(path.join(where.notes, '.git', 'config'), '[core]\n')
    await writeFile(path.join(where.notes, 'journal', '.git', 'config'), '[core]\n')
    expect(await ask(history, 'history.commit', { paths: ['a.md', bad], message: 'x' })).toEqual({ refused: { code } })
    expect(await ask(history, 'history.log', { path: bad })).toEqual({ refused: { code } })
    expect(await ask(history, 'history.read', { path: bad, commit: 'a'.repeat(40) })).toEqual({ refused: { code } })
  })

  it('refuses a link that leads out of the notes folder, and hetu\'s own folders inside it', async () => {
    const outside = path.join(where.base, 'outside')
    await mkdir(outside)
    await writeFile(path.join(outside, 'secret.md'), 'secret')
    await symlink(outside, path.join(where.notes, 'link'), 'junction')
    const history = await started(where)
    expect(await ask(history, 'history.commit', { paths: ['link/secret.md'], message: 'x' })).toEqual({ refused: { code: 'not-granted' } })
    // A notes folder picked around hetu's own folders
    const wide = createHistory()
    await wide.start(where.dataDir)
    wide.role.open({ folder: where.base, dataDir: where.dataDir, installDir: where.installDir })
    expect(await ask(wide, 'history.commit', { paths: ['data/state/switches.json'], message: 'x' })).toEqual({ refused: { code: 'not-granted' } })
    expect(await ask(wide, 'history.commit', { paths: ['notes/a.md'], message: 'x' })).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
  })

  it('answers not-found for a commit that isn\'t there or holds no such note', async () => {
    const history = await started(where)
    const commit = await commitOf(history, ['a.md'])
    expect(await ask(history, 'history.read', { path: 'a.md', commit: 'b'.repeat(40) })).toEqual({ refused: { code: 'not-found' } })
    expect(await ask(history, 'history.read', { path: 'journal/b.md', commit })).toEqual({ refused: { code: 'not-found' } })
    expect(await ask(history, 'history.read', { path: 'journal', commit })).toEqual({ refused: { code: 'not-found' } })
  })
})

describe('a name spelled with no dot that leads to a dot name', () => {
  // The 8.3 short name Windows made for a name in a folder, as dir /x shows it. null when the volume makes none
  async function shortName(dir: string, name: string): Promise<string | null> {
    const { stdout } = await promisify(execFile)('cmd.exe', ['/d', '/c', 'dir', '/x', '/a'], { cwd: dir })
    for (const line of stdout.split(/\r?\n/).map(l => l.trimEnd())) {
      if (!line.endsWith(` ${name}`)) continue
      const short = line.slice(0, -name.length).trimEnd().split(/\s+/).at(-1)
      if (short?.includes('~')) return short
    }
    return null
  }

  // A second notes folder with the same plain notes and nothing else, where each name below is missing. Each call
  // answers in where what it answers there, the scope the gate judges included. The commit made first in each
  // stands for the other. Two notes folders, then a prepare, a commit, a log and a read in each for each of up to six
  // spellings, each running git, took 4 to 5 s on a shared Windows runner, up to vitest's 5 s
  it('answers commit, log and read as for a missing name, through a junction and an 8.3 short name', async () => {
    const bare = await place()
    await mkdir(path.join(bare.notes, 'journal'))
    await note(bare, 'a.md', 'note a')
    await note(bare, 'journal/b.md', 'note b')
    await mkdir(path.join(where.notes, '.obsidian'))
    await note(where, '.obsidian/app.json', 'DOT JSON')
    await mkdir(path.join(where.notes, '.git'))
    await note(where, '.git/config', '[core]\n')
    await symlink(path.join(where.notes, '.obsidian'), path.join(where.notes, 'cfg'), 'junction')
    await symlink(path.join(where.notes, '.git'), path.join(where.notes, 'repo'), 'junction')
    const spellings = ['cfg', 'cfg/app.json', 'repo', 'repo/config']
    if (onWindows) {
      const short = await shortName(where.notes, '.obsidian')
      if (short !== null) spellings.push(short, `${short}/app.json`)
    }
    const inDotted = await started(where)
    const inBare = await started(bare)
    const commits = new Map([[inDotted, await commitOf(inDotted, ['a.md'])], [inBare, await commitOf(inBare, ['a.md'])]])
    const both = async (action: string, args: (history: typeof inDotted) => unknown) => {
      const [mine, theirs] = await Promise.all([inDotted, inBare].map(history => ask(history, action, args(history))))
      expect(mine, `${action} ${JSON.stringify(args(inBare))}`).toEqual(theirs)
    }
    for (const spelled of spellings) {
      const call = callOf('history.log', { path: spelled })
      expect(await inDotted.provider.prepare(call), spelled).toEqual(await inBare.provider.prepare(callOf('history.log', { path: spelled })))
      inDotted.provider.release?.(call, { scope: {} })
      await both('history.commit', () => ({ paths: [spelled], message: 'x' }))
      await both('history.log', () => ({ path: spelled }))
      await both('history.read', history => ({ path: spelled, commit: commits.get(history) }))
    }
    const mixed = await commitOf(inDotted, ['journal/b.md', 'cfg/app.json'])
    expect(await ask(inDotted, 'history.read', { path: 'cfg/app.json', commit: mixed })).toEqual({ refused: { code: 'not-found' } })
    expect(await logOf(inDotted, 'cfg')).toEqual([])
  }, 30_000)
})

describe('a folder swapped after prepare', () => {
  // prepare judged a plain folder. One swapped for a junction into a dot folder by perform would put the dot file's
  // bytes in the repo under the plain name
  it('refuses a commit whose folder became a junction into a dot folder after prepare and commits nothing', async () => {
    await mkdir(path.join(where.notes, '.obsidian'))
    await note(where, '.obsidian/b.md', 'DOT B')
    const history = await started(where)
    const first = await commitOf(history, ['a.md'])
    const call = callOf('history.commit', { paths: ['journal/b.md'], message: 'swapped' })
    const prepared = await history.provider.prepare(call)
    await rename(path.join(where.notes, 'journal'), path.join(where.notes, 'journal-was'))
    await symlink(path.join(where.notes, '.obsidian'), path.join(where.notes, 'journal'), 'junction')
    await expect(history.provider.perform(call, prepared as never)).rejects.toEqual({ code: 'not-granted' })
    expect((await logOf(history, 'a.md')).map(listed => listed.commit)).toEqual([first])
    expect(await logOf(history, 'journal/b.md')).toEqual([])
  })

  // The caller's spelling resolved again gives the key prepare took and another path, so the commit asks the gate again
  // through the call's judge and goes on when it allows the new paths
  const judging = (call: Call, asked: string[][], answer: { code: 'not-granted' } | null = null): Call => ({
    ...call,
    judge: (paths: readonly string[]) => {
      asked.push([...paths])
      return answer
    },
  })

  it.runIf(onWindows || process.platform === 'darwin')('commits a note whose folder another program renamed in case since prepare', async () => {
    const history = await started(where)
    const asked: string[][] = []
    const call = judging(callOf('history.commit', { paths: ['journal/b.md'], message: 'renamed' }), asked)
    const prepared = await history.provider.prepare(call)
    await rename(path.join(where.notes, 'journal'), path.join(where.notes, 'Journal'))
    const made = await history.provider.perform(call, prepared as never) as { commit: string }
    expect(asked).toEqual([['Journal/b.md']])
    expect(await ask(history, 'history.read', { path: 'journal/b.md', commit: made.commit })).toEqual({ text: 'note b', version: sha256('note b') })
  })

  it.runIf(onWindows || process.platform === 'darwin')('refuses and commits nothing for a note whose folder another program renamed in case since prepare when the call has no judge or its judge refuses', async () => {
    const history = await started(where)
    const first = await commitOf(history, ['a.md'])
    for (const judge of ['none', 'refusing'] as const) {
      const asked: string[][] = []
      const plain = callOf('history.commit', { paths: ['a.md', 'journal/b.md'], message: 'renamed' })
      const call = judge === 'none' ? plain : judging(plain, asked, { code: 'not-granted' })
      const prepared = await history.provider.prepare(call)
      await rename(path.join(where.notes, 'journal'), path.join(where.notes, 'Journal'))
      await expect(history.provider.perform(call, prepared as never), judge).rejects.toEqual({ code: 'not-granted' })
      await rename(path.join(where.notes, 'Journal'), path.join(where.notes, 'journal'))
      expect(asked).toEqual(judge === 'none' ? [] : [['a.md', 'Journal/b.md']])
    }
    expect((await logOf(history, 'a.md')).map(listed => listed.commit)).toEqual([first])
  })

  it.runIf(onWindows || process.platform === 'darwin')('commits a note once when two spellings of its new folder are one folder by perform', async () => {
    const history = await started(where)
    const asked: string[][] = []
    const call = judging(callOf('history.commit', { paths: ['inbox/x.md', 'Inbox/x.md'], message: 'one folder' }), asked)
    const prepared = await history.provider.prepare(call)
    expect((prepared as { scope: { paths: string[] } }).scope.paths).toEqual(['inbox/x.md', 'Inbox/x.md'])
    await mkdir(path.join(where.notes, 'Inbox'))
    await note(where, 'Inbox/x.md', 'note x')
    const made = await history.provider.perform(call, prepared as never) as { commit: string }
    expect(asked).toEqual([['Inbox/x.md', 'Inbox/x.md']])
    expect(await ask(history, 'history.read', { path: 'inbox/x.md', commit: made.commit })).toEqual({ text: 'note x', version: sha256('note x') })
    const repo = path.join(where.dataDir, 'host', 'history', (await readdir(path.join(where.dataDir, 'host', 'history'))).find(name => name !== 'empty')!, 'shadow.git')
    const { stdout } = await promisify(execFile)('git', [`--git-dir=${repo}`, 'ls-tree', '-r', '--name-only', made.commit])
    expect(stdout.trim().split('\n')).toEqual(['Inbox/x.md'])
  })

  // A folder gone since prepare holds no note, so the commit records the note gone, as for any missing one
  it('commits a note whose folder is gone since prepare as gone', async () => {
    const history = await started(where)
    await commitOf(history, ['journal/b.md'])
    const call = callOf('history.commit', { paths: ['journal/b.md'], message: 'gone' })
    const prepared = await history.provider.prepare(call)
    await rename(path.join(where.notes, 'journal'), path.join(where.notes, 'journal-was'))
    const made = await history.provider.perform(call, prepared as never) as { commit: string }
    expect(await ask(history, 'history.read', { path: 'journal/b.md', commit: made.commit })).toEqual({ refused: { code: 'not-found' } })
  })
})

describe('where the history lives', () => {
  it('keeps a repo of its own under the data folder, with no hooks folder, and puts nothing in the notes folder', async () => {
    const history = await started(where)
    const before = (await readdir(where.notes, { recursive: true })).sort()
    await commitOf(history, ['a.md'])
    expect((await readdir(where.notes, { recursive: true })).sort()).toEqual(before)
    const home = path.join(where.dataDir, 'host', 'history')
    const repos = (await readdir(home)).filter(name => /^[0-9a-f]{16}$/.test(name))
    expect(repos).toHaveLength(1)
    const repo = path.join(home, repos[0], 'shadow.git')
    expect(await exists(path.join(repo, 'HEAD'))).toBe(true)
    expect(await exists(path.join(repo, 'hooks'))).toBe(false)
  })

  it('keeps each notes folder\'s history apart and finds it again when the folder is picked again', async () => {
    const other = path.join(where.base, 'other')
    await mkdir(other)
    await writeFile(path.join(other, 'a.md'), 'the other a')
    const history = await started(where)
    const first = await commitOf(history, ['a.md'], 'in notes')
    history.role.open({ folder: other, dataDir: where.dataDir, installDir: where.installDir })
    expect(await logOf(history, 'a.md')).toEqual([])
    expect(await ask(history, 'history.read', { path: 'a.md', commit: first })).toEqual({ refused: { code: 'not-found' } })
    const second = await commitOf(history, ['a.md'], 'in other')
    history.role.open({ folder: where.notes, dataDir: where.dataDir, installDir: where.installDir })
    expect((await logOf(history, 'a.md')).map(entry => entry.commit)).toEqual([first])
    expect(second).not.toBe(first)
  })

  it('ends a call prepared under one folder once another is picked', async () => {
    const history = await started(where)
    const call = callOf('history.commit', { paths: ['a.md'], message: 'x' })
    const prepared = await history.provider.prepare(call)
    history.role.open({ folder: path.join(where.base, 'elsewhere'), dataDir: where.dataDir, installDir: where.installDir })
    await expect(history.provider.perform(call, prepared as never)).rejects.toEqual({ code: 'unavailable' })
  })

  it('passes a git planted in the notes folder by and uses the next one on the path', async () => {
    const planted = path.join(where.notes, 'bin')
    await mkdir(planted)
    // Running this would fail every call: an empty file under git's name
    await writeFile(path.join(planted, onWindows ? 'git.exe' : 'git'), '', { mode: 0o755 })
    const history = await started(where, { path: [planted, process.env.PATH].join(path.delimiter) })
    expect(await commitOf(history, ['a.md'])).toMatch(/^[0-9a-f]{40}$/)
  })

  it('stops serving once closed', async () => {
    const history = await started(where)
    history.close()
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual({ refused: { code: 'unavailable' } })
  })

  it('reads a note only at a commit, never through the id of a tree', async () => {
    const history = await started(where)
    await note(where, 'journal/a.md', 'the a in journal')
    const commit = (await commitOf(history, ['a.md', 'journal/a.md']))!
    const repo = path.join(where.dataDir, 'host', 'history', (await readdir(path.join(where.dataDir, 'host', 'history'))).find(name => /^[0-9a-f]{16}$/.test(name))!, 'shadow.git')
    const { stdout } = await promisify(execFile)('git', ['--git-dir', repo, 'rev-parse', `${commit}:journal`])
    expect(await ask(history, 'history.read', { path: 'a.md', commit: stdout.trim() })).toEqual({ refused: { code: 'not-found' } })
    expect(await ask(history, 'history.read', { path: 'a.md', commit })).toMatchObject({ text: 'note a' })
  })
})

describe('a git that cannot say what the last commit is', () => {
  const failed = { refused: expect.objectContaining({ message: expect.stringMatching(/^git rev-(parse|list) ended with /) }) }

  // The real git behind a script that fails the next rev-parse once armed, as end says
  async function failsOnce(end: string) {
    const real = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
    const bin = path.join(where.base, 'cmd')
    await mkdir(bin)
    const armed = path.join(where.base, 'armed')
    await writeFile(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *' rev-parse '*) if [ -e '${armed}' ]; then /bin/rm '${armed}'; ${end}; fi;;
esac
exec '${real}' "$@"
`, { mode: 0o755 })
    return { path: bin, arm: () => writeFile(armed, '') }
  }

  const ends = [['exits 1', 'exit 1'], ['exits 128', 'exit 128'], ['is killed', 'kill -KILL $$']]

  it.skipIf(onWindows).each(ends)('fails a log, and never lists no commit, when rev-parse %s', async (_, end) => {
    const once = await failsOnce(end)
    const history = await started(where, { path: once.path })
    await commitOf(history, ['a.md'], 'first')
    await once.arm()
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual(failed)
    expect((await logOf(history, 'a.md')).map(listed => listed.message)).toEqual(['first'])
  })

  it.skipIf(onWindows).each(ends)('fails a commit of deletions, and never answers none, when rev-parse %s', async (_, end) => {
    const once = await failsOnce(end)
    const history = await started(where, { path: once.path })
    await commitOf(history, ['a.md'])
    await rm(path.join(where.notes, 'a.md'))
    await once.arm()
    expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'gone' })).toEqual(failed)
    expect(await commitOf(history, ['a.md'], 'gone')).toMatch(/^[0-9a-f]{40}$/)
    expect((await logOf(history, 'a.md')).map(listed => listed.message)).toEqual(['gone', 'save'])
  })

  it.each([['holds no id', 'garbage\n'], ['is empty', ''], ['names a commit that is gone', `${'1'.repeat(40)}\n`]])('fails a log and a commit of deletions when the branch %s', async (_, ref) => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    await writeFile(path.join(await repoDir(), 'refs', 'heads', 'main'), ref)
    await rm(path.join(where.notes, 'a.md'))
    expect(await ask(history, 'history.log', { path: 'a.md' })).toEqual(failed)
    expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'gone' })).toEqual(failed)
  })

  it('reads a repo with no commit as empty, one holding objects no commit names too', async () => {
    const history = await started(where)
    expect(await logOf(history, 'a.md')).toEqual([])
    expect(await ask(history, 'history.commit', { paths: ['gone.md'], message: 'x' })).toEqual({ commit: null })
    // As a first commit that failed after storing a note leaves it
    await promisify(execFile)('git', ['--git-dir', await repoDir(), 'hash-object', '-w', path.join(where.notes, 'a.md')])
    expect(await logOf(history, 'a.md')).toEqual([])
    expect(await commitOf(history, ['a.md'])).toMatch(/^[0-9a-f]{40}$/)
  })
})

describe('what a stopped git leaves behind', () => {
  it('commits through an index lock a git ended mid-write left, since history alone writes its repo', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    await writeFile(path.join(await repoDir(), 'index.lock'), '')
    await note(where, 'a.md', 'note a, edited')
    expect(await commitOf(history, ['a.md'])).toMatch(/^[0-9a-f]{40}$/)
  })

  // Every text of a note history holds, newest first
  async function textsOf(history: History, name: string): Promise<unknown[]> {
    const texts: unknown[] = []
    for (const { commit } of await logOf(history, name)) texts.push((await ask(history, 'history.read', { path: name, commit }) as { text: string }).text)
    return texts
  }

  const locks = ['HEAD.lock', 'refs/heads/main.lock']

  it.each([[['HEAD.lock']], [['refs/heads/main.lock']], [locks]])('commits through the ref locks a git ended mid-write left, %j', async left => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    const repo = await repoDir()
    for (const name of left) await writeFile(path.join(repo, name), '')
    await note(where, 'a.md', 'note a, edited')
    expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'x' })).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(await textsOf(history, 'a.md')).toEqual(['note a, edited', 'note a'])
    for (const name of left) expect(await exists(path.join(repo, name))).toBe(false)
  })

  it('commits through the list lock of a repo that keeps its refs in a reftable', async context => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    const repo = await repoDir()
    await rename(repo, path.join(where.base, 'was.git'))
    const made = await promisify(execFile)('git', ['init', '--quiet', '--bare', '--template=', '--initial-branch=main', '--ref-format=reftable', repo]).catch(() => null)
    if (made === null) return context.skip()
    await writeFile(path.join(repo, 'reftable', 'tables.list.lock'), '')
    expect(await commitOf(history, ['a.md'])).toMatch(/^[0-9a-f]{40}$/)
  })

  // init writes HEAD and the config before the folder of objects, without which git takes the folder for no repo
  it('makes a repo whose init was ended halfway again', async () => {
    const first = await started(where)
    await commitOf(first, ['a.md'])
    first.close()
    const repo = await repoDir()
    for (const part of ['objects', 'refs', 'index']) await rm(path.join(repo, part), { recursive: true })
    await rm(path.join(path.dirname(repo), 'folder.txt'))
    for (const name of ['config.lock', 'HEAD.lock']) await writeFile(path.join(repo, name), '')
    const history = await started(where)
    expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'x' })).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
    expect(await textsOf(history, 'a.md')).toEqual(['note a'])
  })

  it('keeps every commit and HEAD of a repo whose folder.txt is gone', async () => {
    const first = await started(where)
    await commitOf(first, ['a.md'])
    await note(where, 'a.md', 'second')
    await commitOf(first, ['a.md'])
    const before = await logOf(first, 'a.md')
    first.close()
    const repo = await repoDir()
    const head = await readFile(path.join(repo, 'HEAD'), 'utf8')
    await rm(path.join(path.dirname(repo), 'folder.txt'))
    const history = await started(where)
    expect(await logOf(history, 'a.md')).toEqual(before)
    await note(where, 'a.md', 'third')
    const commit = await commitOf(history, ['a.md'])
    expect((await logOf(history, 'a.md')).map(listed => listed.commit)).toEqual([commit, ...before.map(listed => listed.commit)])
    expect(await textsOf(history, 'a.md')).toEqual(['third', 'second', 'note a'])
    expect(await readFile(path.join(repo, 'HEAD'), 'utf8')).toBe(head)
    expect(await exists(path.join(path.dirname(repo), 'folder.txt'))).toBe(true)
  })

  // A close ends the git under way. Where the system ends it with no cleanup its locks stay
  it.each([['once a ref lock shows', true], ['at a random time', false]])('keeps each text in one commit when closed %s', async (_, aimed) => {
    let history = await started(where)
    const names = ['a.md', 'journal/b.md']
    const texts = ['start']
    const write = (text: string) => Promise.all(names.map(name => note(where, name, text)))
    await write('start')
    await commitOf(history, names)
    const repo = await repoDir()
    // As long as a commit takes once the repo is made
    const before = Date.now()
    texts.unshift('second')
    await write('second')
    await commitOf(history, names)
    const whole = Date.now() - before
    const shows = async () => (await Promise.all(locks.map(name => exists(path.join(repo, name))))).includes(true)
    for (let round = 0; round < 6; round++) {
      texts.unshift(`text ${round}`)
      await write(texts[0])
      const waited = Math.round(Math.random() * whole)
      let over = false
      const going = ask(history, 'history.commit', { paths: names, message: 'cut' }).then(() => { over = true })
      if (aimed) while (!over && !await shows()) await new Promise(resolve => setImmediate(resolve))
      else await new Promise(resolve => setTimeout(resolve, waited))
      history.close()
      await going
      history = await started(where)
      const next = await ask(history, 'history.commit', { paths: names, message: 'next' })
      expect(next, `closed after ${aimed ? 'a lock' : `${waited} ms`}, answered ${inspect(next)}`).toHaveProperty('commit')
    }
    for (const name of names) expect(await textsOf(history, name)).toEqual(texts)
  }, 60000)

  // Git for Windows puts a small git.exe on the PATH that starts the real one and waits for it, so a close ends the first
  // and the real git goes on. Here a script stands in for it. Once armed, the real git of the step cut waits until the
  // next commit is at the step meets, or tries looks 20 ms apart, and the next commit waits there until that git is done
  // or gone. go lets that git run
  async function smallGit(cut: string, meets: string, tries: number) {
    const real = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
    const bin = path.join(where.base, 'cmd')
    await mkdir(bin)
    const at = (name: string) => path.join(where.base, name)
    await writeFile(path.join(bin, 'git'), `#!/bin/sh
case " $* " in
  *' ${cut} '*) if [ -e '${at('armed')}' ]; then
    /bin/rm '${at('armed')}'
    /bin/sh -c 'echo $$ > "${at('pid')}"; n=0; while [ ! -e "${at('met')}" ] && [ $n -lt ${tries} ]; do n=$((n+1)); /bin/sleep 0.02; done; "${real}" "$@"; code=$?; : > "${at('done')}"; exit $code' git "$@"
    exit $?
  fi;;
esac
case " $* " in
  *' ${meets} '*) if [ -s '${at('pid')}' ]; then
    : > '${at('met')}'
    while [ ! -e '${at('done')}' ] && kill -0 "$(/bin/cat '${at('pid')}')" 2>/dev/null; do /bin/sleep 0.02; done
  fi;;
esac
'${real}' "$@"
`, { mode: 0o755 })
    return {
      path: bin,
      // Closes history once the git of the step cut is at work in a commit of a.md
      async closeAt(history: History) {
        await writeFile(at('armed'), '')
        const going = ask(history, 'history.commit', { paths: ['a.md'], message: 'cut' })
        await expect.poll(() => readFile(at('pid'), 'utf8').catch(() => ''), { timeout: CORE_ANSWER }).toMatch(/\d/)
        history.close()
        await going
      },
      go: () => writeFile(at('met'), ''),
      done: () => expect.poll(() => exists(at('done')), { timeout: CORE_ANSWER }).toBe(true),
    }
  }

  const onceOver = [['update-ref', 'update-ref'], ['read-tree', 'write-tree']]

  it.skipIf(onWindows).each(onceOver)('keeps each text in one commit when the %s of a closed commit lives on until the %s of the next', async (cut, meets) => {
    const small = await smallGit(cut, meets, 50)
    let history = await started(where, { path: small.path })
    await commitOf(history, ['a.md'])
    await note(where, 'a.md', 'second')
    await small.closeAt(history)
    history = await started(where, { path: small.path, leftMs: SETTLED })
    const next = await ask(history, 'history.commit', { paths: ['a.md'], message: 'next' })
    // Both looked at, so a red says what was answered and what was kept
    expect({ answered: inspect(next), texts: await textsOf(history, 'a.md') }).toEqual({ answered: expect.stringMatching(/^{ commit: /), texts: ['second', 'note a'] })
  }, LONG_TEST_BODY)

  // The same history started again after a close, as hetu does when history is switched off and on
  async function on(history: History, folder = where.notes) {
    await history.start(where.dataDir)
    history.role.open({ folder, dataDir: where.dataDir, installDir: where.installDir })
  }

  // A history with a commit of 'note a', closed while the step cut of a commit of 'second' is at work and started again
  async function closedAt(cut: string, meets: string, leftMs: number) {
    const small = await smallGit(cut, meets, 1500)
    const history = await started(where, { path: small.path, leftMs })
    await commitOf(history, ['a.md'])
    await note(where, 'a.md', 'second')
    await small.closeAt(history)
    await on(history)
    return { small, history, commit: () => ask(history, 'history.commit', { paths: ['a.md'], message: 'next' }) }
  }

  // config.lock stands for a lock of the git still at work, since no git that runs here needs it
  it.skipIf(onWindows).each(onceOver)('refuses a commit while the %s of a closed one still runs past the limit, its locks left alone, and takes it once that is over', async (cut, meets) => {
    const { small, history, commit } = await closedAt(cut, meets, 100)
    const lock = path.join(await repoDir(), 'config.lock')
    await writeFile(lock, '')
    for (let i = 0; i < 2; i++) expect(await commit()).toEqual({ refused: { code: 'unavailable' } })
    expect(await exists(lock)).toBe(true)
    expect(await textsOf(history, 'a.md')).toEqual(['note a'])
    await small.go()
    await small.done()
    await expect.poll(commit, { timeout: CORE_ANSWER }).toHaveProperty('commit')
    expect(await exists(lock)).toBe(false)
    expect(await textsOf(history, 'a.md')).toEqual(['second', 'note a'])
  }, LONG_TEST_BODY)

  it.skipIf(onWindows)('commits in another folder while a git of the first still runs', async () => {
    const { small, history, commit } = await closedAt('update-ref', 'no step', 100)
    const other = path.join(where.base, 'other')
    await mkdir(other)
    await writeFile(path.join(other, 'a.md'), 'the other a')
    await on(history, other)
    expect(await commit()).toMatchObject({ commit: expect.stringMatching(/^[0-9a-f]{40}$/) })
    await small.go()
    await small.done()
  }, LONG_TEST_BODY)

  // A failed commit puts the index back only when no git left runs, so one that is over has to be forgotten
  it.skipIf(onWindows)('puts the index back after a failed commit once the git left is over', async () => {
    const { small, commit } = await closedAt('read-tree', 'no step', SETTLED)
    await small.go()
    await small.done()
    expect(await commit()).toHaveProperty('commit')
    await note(where, 'a.md', 'third')
    const repo = await repoDir()
    const target = path.join(where.base, 'target')
    await mkdir(target)
    await symlink(target, path.join(repo, 'refs', 'heads', 'main.lock'), 'junction')
    expect(await commit()).toHaveProperty('refused')
    const { stdout } = await promisify(execFile)('git', ['--git-dir', repo, 'diff-index', '--cached', '--name-only', 'refs/heads/main'])
    expect(stdout).toBe('')
  }, LONG_TEST_BODY)

  it.skipIf(onWindows)('ends a commit that waits for a git left when history is switched off and on meanwhile', async () => {
    const { small, history, commit } = await closedAt('read-tree', 'no step', SETTLED)
    const waiting = commit()
    await new Promise(resolve => setTimeout(resolve, 300)) // no event tells that the commit waits, one still on its way there is refused too
    history.close()
    await on(history)
    await small.go()
    expect(await waiting).toEqual({ refused: { code: 'unavailable' } })
    expect(await textsOf(history, 'a.md')).toEqual(['note a'])
    expect(await commit()).toHaveProperty('commit')
    expect(await textsOf(history, 'a.md')).toEqual(['second', 'note a'])
  }, LONG_TEST_BODY)

  // Only a git a close ended counts as left. One that ended by itself is done, whatever it started
  it.skipIf(onWindows)('goes on committing with a git that leaves a child behind at each commit', async () => {
    const real = (await findProgram('git', { path: process.env.PATH, outside: [] }))!
    const bin = path.join(where.base, 'cmd')
    await mkdir(bin)
    await writeFile(path.join(bin, 'git'), `#!/bin/sh\ncase " $* " in *' write-tree '*) /bin/sleep 5 & ;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 })
    const history = await started(where, { path: bin, leftMs: 100 })
    for (const text of ['one', 'two', 'three']) {
      await note(where, 'a.md', text)
      expect(await ask(history, 'history.commit', { paths: ['a.md'], message: text })).toHaveProperty('commit')
    }
    expect(await textsOf(history, 'a.md')).toEqual(['three', 'two', 'one'])
  }, LONG_TEST_BODY)

  it('leaves a lock that is a link where it is and refuses the commit', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    const repo = await repoDir()
    const target = path.join(where.base, 'target')
    await mkdir(target)
    await writeFile(path.join(target, 'kept'), 'kept')
    await note(where, 'a.md', 'note a, edited')
    for (const name of ['index.lock', ...locks]) {
      const lock = path.join(repo, name)
      await symlink(target, lock, 'junction')
      expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'x' })).toHaveProperty('refused')
      expect(await exists(lock)).toBe(true)
      await rm(lock, { recursive: true })
    }
    expect(await readdir(target)).toEqual(['kept'])
  })

  it('removes no lock of another repo, the notes\' own or one a link leads to', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    const repo = await repoDir()
    const run = promisify(execFile)
    const other = path.join(where.base, 'other.git')
    await run('git', ['init', '--quiet', '--bare', '--template=', '--initial-branch=main', other])
    await run('git', ['init', '--quiet', where.notes])
    const left = ['index.lock', 'HEAD.lock', 'config.lock'].flatMap(name => [path.join(other, name), path.join(where.notes, '.git', name)])
    const branch = path.join(other, 'refs', 'heads', 'main.lock')
    for (const lock of [...left, branch]) await writeFile(lock, 'theirs')
    await note(where, 'a.md', 'note a, edited')
    // The branch's folder first, then the whole repo
    await rename(path.join(repo, 'refs', 'heads'), path.join(where.base, 'heads'))
    await symlink(path.dirname(branch), path.join(repo, 'refs', 'heads'), 'junction')
    await ask(history, 'history.commit', { paths: ['a.md'], message: 'x' })
    await rename(repo, path.join(where.base, 'was.git'))
    await symlink(other, repo, 'junction')
    expect(await ask(history, 'history.commit', { paths: ['a.md'], message: 'x' })).toHaveProperty('refused')
    for (const lock of [...left, branch]) expect(await readFile(lock, 'utf8')).toBe('theirs')
  })

  it('commits only the notes a call names, whatever an earlier git left staged in the index', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'])
    // A blob staged under another name, as a git ended between update-index and commit-tree would leave it
    const repo = await repoDir()
    const run = promisify(execFile)
    const { stdout: blob } = await run('git', ['--git-dir', repo, 'hash-object', '-w', path.join(where.notes, 'a.md')])
    await run('git', ['--git-dir', repo, 'update-index', '--add', '--cacheinfo', `100644,${blob.trim()},stray.md`])
    await note(where, 'a.md', 'note a, edited')
    const commit = (await commitOf(history, ['a.md']))!
    const { stdout } = await run('git', ['--git-dir', repo, 'ls-tree', '--name-only', '-r', commit])
    expect(stdout.trim().split('\n')).toEqual(['a.md'])
  })
})

describe('a call that waits its turn', () => {
  it('answers timeout for a call whose deadline passed before its turn, and commits nothing', async () => {
    const history = await started(where)
    const call = { ...callOf('history.commit', { paths: ['a.md'], message: 'late' }), deadline: Date.now() - 1 }
    const prepared = await history.provider.prepare(call)
    await expect(history.provider.perform(call, prepared as never)).rejects.toEqual({ code: 'timeout' })
    expect(await logOf(history, 'a.md')).toEqual([])
  })

  it('ends a call queued behind another once a new folder is picked while it waits', async () => {
    const history = await started(where)
    const first = callOf('history.commit', { paths: ['a.md'], message: 'first' })
    const second = callOf('history.commit', { paths: ['journal/b.md'], message: 'second' })
    const [p1, p2] = [await history.provider.prepare(first), await history.provider.prepare(second)]
    const running = history.provider.perform(first, p1 as never)
    const waiting = history.provider.perform(second, p2 as never)
    history.role.open({ folder: path.join(where.base, 'elsewhere'), dataDir: where.dataDir, installDir: where.installDir })
    await running.catch(() => {})
    await expect(waiting).rejects.toEqual({ code: 'unavailable' })
  })
})

describe('a page of the log', () => {
  // 90 messages of 4096 characters at three bytes each are past a megabyte
  it('answers a large page of the longest messages', async () => {
    const history = await started(where)
    const message = '河'.repeat(4096)
    for (let i = 0; i < 90; i++) {
      await note(where, 'a.md', `version ${i}`)
      await commitOf(history, ['a.md'], message)
    }
    const listed = await logOf(history, 'a.md', 200)
    expect(listed).toHaveLength(90)
    expect(listed[0].message).toBe(message)
  }, 180000)

  // A build from before dot names were refused could have committed one. Nothing reads it back, but the log of a folder
  // would name the commit with its author, date and message
  it('leaves out of a folder\'s log a commit that changed only dot files under it, a page at a time', async () => {
    const history = await started(where)
    const plain = await commitOf(history, ['journal/b.md'], 'plain')
    const repo = path.join(where.dataDir, 'host', 'history', (await readdir(path.join(where.dataDir, 'host', 'history'))).find(name => name !== 'empty')!, 'shadow.git')
    const env = { ...process.env, GIT_DIR: repo, GIT_INDEX_FILE: path.join(where.base, 'index'), GIT_AUTHOR_NAME: 'old', GIT_AUTHOR_EMAIL: 'old@hetu.invalid', GIT_COMMITTER_NAME: 'old', GIT_COMMITTER_EMAIL: 'old@hetu.invalid' }
    const gitIn = async (args: string[], input?: string) => {
      const running = promisify(execFile)('git', args, { env, cwd: where.base })
      if (input !== undefined) running.child.stdin!.end(input)
      return (await running).stdout.trim()
    }
    // One commit on top of the last, as an older build would have made it, with the paths given
    const planted = async (paths: string[], message: string) => {
      const blob = await gitIn(['hash-object', '-w', '--stdin'], `${message} bytes`)
      await gitIn(['read-tree', 'refs/heads/main'])
      for (const at of paths) await gitIn(['update-index', '--add', '--cacheinfo', `100644,${blob},${at}`])
      const made = await gitIn(['commit-tree', await gitIn(['write-tree']), '-p', 'refs/heads/main', '-m', message])
      await gitIn(['update-ref', 'refs/heads/main', made])
      return made
    }
    const mixed = await planted(['journal/.hidden.md', 'journal/c.md'], 'mixed')
    await planted(['journal/.hidden.md'], 'dot file')
    await planted(['journal/.config/x.md', 'journal/deep/.obsidian/app.json', 'journal/\u200c.cfg'], 'dot folders')
    await planted(['.obsidian/app.json'], 'outside the folder')
    expect((await logOf(history, 'journal')).map(listed => listed.message)).toEqual(['mixed', 'plain'])
    expect((await logOf(history, 'journal', 1)).map(listed => listed.commit)).toEqual([mixed])
    expect((await logOf(history, 'journal/b.md')).map(listed => listed.commit)).toEqual([plain])
    expect(await ask(history, 'history.log', { path: 'journal/.hidden.md' })).toEqual({ refused: { code: 'not-granted' } })
  })
})

describe('whose call it is', () => {
  it('serves any caller the router hands it, a plugin or a window, since the gate decided', async () => {
    const history = await started(where)
    await commitOf(history, ['a.md'], 'x', { caller: git })
    expect(await ask(history, 'history.log', { path: 'a.md' }, { caller: editor })).toMatchObject({ commits: [{ message: 'x' }] })
  })
})
