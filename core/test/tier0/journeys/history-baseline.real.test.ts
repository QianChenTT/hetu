// A note opened and saved after the batch under way at the open has landed, while note history's first-start baseline
// is still committing the others, on the driven build with the shipped plugins. The baseline commits the notes already
// on disk in batches of 64, so a notes folder of 600 runs ten. The note's history must start from its text before the
// save, with the saved text as a later commit. A save inside the batch under way at the open is not covered here: it
// loses the old text until core keeps a note's bytes before its first write
// History is read the way git holds it, read-only, from the repo history keeps under the instance's data folder: the
// drawer shows a commit's text only once a person picks its row
import { execFile } from 'node:child_process'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, it } from 'vitest'
import { start, until, type Instance } from '../instance.ts'
import { openFromFiles, step, typeInNote } from './steps.ts'

const run = promisify(execFile)

// Copied from the note-history plugin: a baseline batch holds 64 notes and its commits carry this message, and the
// quiet commit comes 30 s after a save
const NOTES_PER_BATCH = 64
const BASELINE_MESSAGE = 'Kept as it was on disk when history first started'
const QUIET_COMMIT_MS = 30_000

// Waits, each with room over what a slow machine needs. Worst case together with the start and the quit stays under
// TEST_TIMEOUT_MS, which is raised from 240 s to hold the longer wait for the quiet commit
const FIRST_BATCH_WAIT_MS = 90_000
const BATCH_LANDS_WAIT_MS = 30_000
const SAVE_ON_DISK_WAIT_MS = 30_000
const QUIET_COMMIT_WAIT_MS = QUIET_COMMIT_MS + 45_000
const TEST_TIMEOUT_MS = 300_000

// Ten batches, so several remain after the one awaited at the open even on a fast machine
const BULK_NOTES = NOTES_PER_BATCH * 10 - 40
const LAST_BULK_NOTE = `Bulk/Bulk note ${String(BULK_NOTES).padStart(3, '0')}.md`
// Sorts after every Bulk note, so the baseline commits it in a later batch than the first
const TARGET = 'Zzz target.md'
const BEFORE = 'The text this note held before hetu ever saved it.\n'
const SAVED_AFTER_BATCH = 'SAVED-AFTER-BATCH '

// Read-only git on the repo history keeps for the notes folder, with no config from the machine
async function readGit(dir: string, ...args: string[]): Promise<string> {
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_TERMINAL_PROMPT: '0' }
  const { stdout } = await run('git', [`--git-dir=${dir}`, '--literal-pathspecs', '--no-pager', ...args], { env, cwd: path.dirname(dir), maxBuffer: 64 * 1024 * 1024 })
  return stdout
}

// The repo history made for this instance's notes folder, once it exists
async function historyRepo(instance: Instance): Promise<string | null> {
  const home = path.join(instance.data, 'host', 'history')
  const found = []
  for (const entry of await readdir(home, { withFileTypes: true }).catch(() => [])) {
    if (!entry.isDirectory() || entry.name === 'empty') continue
    const dir = path.join(home, entry.name, 'shadow.git')
    if ((await readdir(dir).catch((): string[] => [])).includes('HEAD')) found.push(dir)
  }
  return found.length === 1 ? found[0]! : null
}

const commitsOf = async (dir: string, note: string) =>
  (await readGit(dir, 'log', '--all', '--reverse', '--format=%H', '--', note).catch(() => '')).split('\n').filter(line => line !== '')
// Commits carrying the baseline's message, so a first commit that is not a baseline batch does not count
const baselineBatches = async (dir: string) =>
  (await readGit(dir, 'log', '--all', '--format=%s').catch(() => '')).split('\n').filter(line => line === BASELINE_MESSAGE).length
const countAll = async (dir: string) => Number((await readGit(dir, 'rev-list', '--all', '--count').catch(() => '0')).trim())

it('keeps the text a note held before a save made after the batch under way at the open landed, while the baseline runs', async context => {
  const notes: Record<string, string> = { [TARGET]: BEFORE }
  for (let n = 1; n <= BULK_NOTES; n++) notes[`Bulk/Bulk note ${String(n).padStart(3, '0')}.md`] = `Bulk note ${n}\n${'filler line\n'.repeat(200)}`
  const instance = await start(context, { notes })
  const editor = await instance.editor()
  await step(instance, state => (state.files?.rows?.length ?? 0) > 0)

  // An early batch is under way once the first baseline batch has landed and the target has no commit yet
  let repo: string | null = null
  await until(async () => {
    repo ??= await historyRepo(instance)
    return repo !== null && await baselineBatches(repo) > 0
  }, 'the first batch of the baseline to land', FIRST_BATCH_WAIT_MS)
  // The target is named Zzz so it sorts last and waits in a later batch
  expect(await commitsOf(repo!, TARGET), 'the target waits in a later batch').toEqual([])

  // The test waits for the batch under way at the open to land, standing for a person who reads a note before editing
  // it and takes longer to type and save than that batch takes (64 notes, 1.3 to 2.3 s measured on one Windows
  // machine). Only then does the batch with the open notes leading it go out. A save quicker than that batch still
  // loses the text from before it, as history reads a note's bytes only when its commit comes up
  const countBeforeOpen = await countAll(repo!)
  await openFromFiles(instance, editor, TARGET)
  await until(async () => await countAll(repo!) > countBeforeOpen, 'the batch under way at the open to land', BATCH_LANDS_WAIT_MS)
  await typeInNote(instance, editor, SAVED_AFTER_BATCH)
  await instance.press(editor, 'Mod+s')
  await until(async () => (await readFile(path.join(instance.notes, TARGET), 'utf8')).includes(SAVED_AFTER_BATCH), 'the save on disk', SAVE_ON_DISK_WAIT_MS)
  expect(await commitsOf(repo!, LAST_BULK_NOTE), 'the baseline still under way at the save').toEqual([])

  // The quiet commit (30 s) or the commit at quit lands the saved text, so wait for either. A wait that runs out is
  // let go here and the asserts below name what is missing
  await until(async () => (await commitsOf(repo!, TARGET)).length >= 2, 'the saved text to be committed', QUIET_COMMIT_WAIT_MS).catch(() => {})
  await instance.quit()

  const commits = await commitsOf(repo!, TARGET)
  const texts = await Promise.all(commits.map(commit => readGit(repo!, 'show', `${commit}:${TARGET}`)))
  const saved = await readFile(path.join(instance.notes, TARGET), 'utf8')
  expect(texts[0], 'the note\'s first commit holds its text from before the save').toBe(BEFORE)
  expect(texts.at(-1), 'its last commit holds the saved text: neither the quiet commit nor the commit at quit landed it').toBe(saved)
  expect(saved).toContain(SAVED_AFTER_BATCH)
}, TEST_TIMEOUT_MS)
