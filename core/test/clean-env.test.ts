import { access, chmod, mkdir, realpath, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { asOpened, baseEnv, behindLauncher, findProgram, inside, nullDevice, runClean, throughShare, withDeclared } from '../lib/clean-env.ts'
import { tempDir } from './temp-dir.ts'
import { CORE_ANSWER } from './waits.ts'

const temp = async () => realpath(await tempDir('hetu-clean-env-'))

const win = process.platform === 'win32'
const node = process.execPath
// A file that passes for a program: its name alone matters to the lookup
async function program(dir: string, name: string): Promise<string> {
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, name)
  await writeFile(file, '')
  if (!win) await chmod(file, 0o755)
  return file
}
const tool = win ? 'tool.exe' : 'tool'
const print = (code: string) => ['-e', code]

describe('the environment a command starts from', () => {
  it('is empty on macOS and Linux', () => {
    const ambient = { PATH: '/bin', HOME: '/home/han', NODE_OPTIONS: '--require ./x.js', SECRET: 's' }
    expect(baseEnv(ambient, 'linux')).toEqual({})
    expect(baseEnv(ambient, 'darwin')).toEqual({})
    expect(Object.getPrototypeOf(baseEnv(ambient, 'linux'))).toBeNull()
  })

  // libuv copies these eleven into every Windows child that lacks them, so the base sets each on purpose
  it('holds on Windows what a process start carries anyway, with a PATH of System32 alone in place of hetu\'s own', () => {
    const ambient = {
      SystemRoot: 'C:\\Windows', Path: 'C:\\Users\\han\\bin;C:\\notes\\tools', USERPROFILE: 'C:\\Users\\han', HOMEDRIVE: 'C:',
      HOMEPATH: '\\Users\\han', TEMP: 'C:\\Temp', USERNAME: 'han', USERDOMAIN: 'PC', LOGONSERVER: '\\\\PC', SystemDrive: 'C:', windir: 'C:\\Windows',
      NODE_OPTIONS: '--require ./x.js', SECRET: 's', APPDATA: 'C:\\Users\\han\\AppData\\Roaming',
    }
    expect(baseEnv(ambient, 'win32')).toEqual({
      SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32', USERPROFILE: 'C:\\Users\\han', HOMEDRIVE: 'C:', HOMEPATH: '\\Users\\han',
      TEMP: 'C:\\Temp', USERNAME: 'han', USERDOMAIN: 'PC', LOGONSERVER: '\\\\PC', SystemDrive: 'C:', windir: 'C:\\Windows',
    })
    expect(baseEnv({ SYSTEMROOT: 'D:\\Win' }, 'win32')).toEqual({ SystemRoot: 'D:\\Win', PATH: 'D:\\Win\\System32' })
    expect(baseEnv({}, 'win32')).toEqual({ SystemRoot: 'C:\\Windows', PATH: 'C:\\Windows\\System32' })
  })

  it('puts hetu\'s own PATH in place of the base one only when it is named, as one variable whatever its case', () => {
    const ambient = { SystemRoot: 'C:\\Windows', Path: 'C:\\Users\\han\\bin' }
    const named = withDeclared(baseEnv(ambient, 'win32'), ['Path'], ambient, 'win32')
    expect(Object.keys(named).filter(name => name.toUpperCase() === 'PATH')).toEqual(['Path'])
    expect(named.Path).toBe('C:\\Users\\han\\bin')
  })

  it('adds only the variables named, with the value hetu itself has', () => {
    const ambient = { HOME: '/home/han', PATH: '/bin', SECRET: 's', EMPTY: '' }
    expect(withDeclared({}, ['HOME', 'UNSET', 'EMPTY'], ambient, 'linux')).toEqual({ HOME: '/home/han', EMPTY: '' })
    expect(withDeclared({ SystemRoot: 'C:\\Windows' }, ['PATH'], ambient, 'linux')).toEqual({ SystemRoot: 'C:\\Windows', PATH: '/bin' })
  })

  it('never passes a variable that makes a program load code, nor one that is no name', () => {
    const ambient = { NODE_OPTIONS: '--require ./x.js', GIT_CONFIG_COUNT: '1', LD_PRELOAD: '/x.so', 'A=B': 'x', HOME: '/home/han' }
    expect(withDeclared({}, ['NODE_OPTIONS', 'GIT_CONFIG_COUNT', 'LD_PRELOAD', 'A=B', 'node_options', 'HOME'], ambient, 'linux')).toEqual({ HOME: '/home/han' })
  })

  it('finds a name without case on Windows, as Windows does, and with case elsewhere', () => {
    expect(withDeclared({}, ['path', 'userprofile'], { Path: 'C:\\bin', USERPROFILE: 'C:\\Users\\han' }, 'win32')).toEqual({ path: 'C:\\bin', userprofile: 'C:\\Users\\han' })
    expect(withDeclared({}, ['path'], { PATH: '/bin' }, 'linux')).toEqual({})
  })

  it('names the null device git takes as a config file', () => {
    expect(nullDevice('win32')).toBe('NUL')
    expect(nullDevice('linux')).toBe('/dev/null')
    expect(nullDevice('darwin')).toBe('/dev/null')
  })
})

describe('a program looked up by name', () => {
  it('comes from the first folder on the path that holds it, as its real absolute path', async () => {
    const root = await temp()
    const found = await program(path.join(root, 'second'), tool)
    await mkdir(path.join(root, 'first'))
    const lookup = [path.join(root, 'first'), path.join(root, 'second')].join(path.delimiter)
    expect(await findProgram('tool', { path: lookup, outside: [] })).toBe(found)
    expect(await findProgram('other', { path: lookup, outside: [] })).toBeNull()
    expect(await findProgram('tool', { path: undefined, outside: [] })).toBeNull()
    expect(await findProgram('tool', { path: '', outside: [] })).toBeNull()
  })

  it('skips an entry that is no absolute folder, so the working directory is never searched', async () => {
    const root = await temp()
    await program(path.join(root, 'here'), tool)
    const before = process.cwd()
    process.chdir(path.join(root, 'here'))
    try {
      for (const entry of ['.', '', 'here', `..${path.sep}here`]) {
        expect(await findProgram('tool', { path: entry, outside: [] })).toBeNull()
      }
    } finally {
      process.chdir(before)
    }
  })

  it('skips a folder inside one a command may run nothing from, and a link that leads into one', async () => {
    const root = await temp()
    const notes = path.join(root, 'notes')
    await program(path.join(notes, 'bin'), tool)
    const safe = await program(path.join(root, 'safe'), tool)
    const lookup = [path.join(notes, 'bin'), path.join(root, 'safe')].join(path.delimiter)
    expect(await findProgram('tool', { path: lookup, outside: [notes] })).toBe(safe)
    expect(await findProgram('tool', { path: path.join(notes, 'bin'), outside: [notes] })).toBeNull()
    // The same folder reached through a link outside the notes
    const link = path.join(root, 'link')
    await symlink(path.join(notes, 'bin'), link, 'junction')
    expect(await findProgram('tool', { path: link, outside: [notes] })).toBeNull()
    expect(await findProgram('tool', { path: link, outside: [] })).toBe(path.join(notes, 'bin', tool))
  })

  it('takes an absolute path as it is, by its real path, and refuses one inside such a folder', async () => {
    const root = await temp()
    const notes = path.join(root, 'notes')
    const planted = await program(notes, tool)
    const safe = await program(path.join(root, 'safe'), tool)
    expect(await findProgram(safe, { path: '', outside: [notes] })).toBe(safe)
    expect(await findProgram(planted, { path: '', outside: [notes] })).toBeNull()
    expect(await findProgram(path.join(root, 'safe', 'missing'), { path: '', outside: [] })).toBeNull()
  })

  it('refuses a name with a folder in it, which would be read against the working directory', async () => {
    const root = await temp()
    await program(path.join(root, 'bin'), tool)
    for (const name of ['bin/tool', `bin${path.sep}tool`, './tool', '../bin/tool']) {
      expect(await findProgram(name, { path: root, outside: [] })).toBeNull()
    }
  })

  it.runIf(win)('tries .exe and .com on Windows and never a .cmd or .bat, which a shell would run', async () => {
    const root = await temp()
    await program(path.join(root, 'scripts'), 'tool.cmd')
    await program(path.join(root, 'scripts'), 'other.bat')
    const com = await program(path.join(root, 'bin'), 'tool.com')
    const lookup = [path.join(root, 'scripts'), path.join(root, 'bin')].join(path.delimiter)
    expect(await findProgram('tool', { path: lookup, outside: [] })).toBe(com)
    expect(await findProgram('other', { path: lookup, outside: [] })).toBeNull()
    expect(await findProgram('tool.cmd', { path: lookup, outside: [] })).toBeNull()
    expect(await findProgram(path.join(root, 'scripts', 'other.bat'), { path: '', outside: [] })).toBeNull()
    expect(await findProgram('TOOL.COM', { path: lookup, outside: [] })).toBe(com)
  })

  it('tries each spelling in turn on Windows, for a bare name and for an absolute path', async () => {
    const root = await temp()
    const com = await program(path.join(root, 'bin'), 'tool.com')
    const bare = path.join(root, 'bin', 'tool')
    expect(await findProgram('tool', { path: path.join(root, 'bin'), outside: [], platform: 'win32' })).toBe(com)
    expect(await findProgram(bare, { path: '', outside: [], platform: 'win32' })).toBe(com)
    const exe = await program(path.join(root, 'bin'), 'tool.exe')
    expect(await findProgram('tool', { path: path.join(root, 'bin'), outside: [], platform: 'win32' })).toBe(exe)
    expect(await findProgram(bare, { path: '', outside: [], platform: 'win32' })).toBe(exe)
  })

  it.runIf(!win)('takes only a file the user may execute', async () => {
    const root = await temp()
    const file = path.join(root, 'tool')
    await writeFile(file, '')
    await chmod(file, 0o644)
    expect(await findProgram('tool', { path: root, outside: [] })).toBeNull()
    await chmod(file, 0o755)
    expect(await findProgram('tool', { path: root, outside: [] })).toBe(file)
  })
})

describe('whether a path lies inside a folder', () => {
  it('holds for the folder and what is under it, never for a name that only starts alike', () => {
    const folder = path.join(path.sep, 'data', 'notes')
    expect(inside(folder, folder)).toBe(true)
    expect(inside(folder, path.join(folder, 'a', 'b.md'))).toBe(true)
    expect(inside(folder, `${folder}-other`)).toBe(false)
    expect(inside(folder, path.join(path.sep, 'data'))).toBe(false)
  })

  it('ignores case where the volume does', () => {
    const folder = path.join(path.sep, 'Data', 'Notes')
    expect(inside(folder, path.join(path.sep, 'data', 'notes', 'a.md'), 'win32')).toBe(true)
    expect(inside(folder, path.join(path.sep, 'data', 'notes', 'a.md'), 'darwin')).toBe(true)
    expect(inside(folder, path.join(path.sep, 'data', 'notes', 'a.md'), 'linux')).toBe(false)
  })
})

describe('running a program', () => {
  it('gives its exit code and what it wrote', async () => {
    const cwd = await temp()
    const ran = await runClean(node, print('process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 3'), { cwd, env: baseEnv(), maxOutput: 1024 })
    expect({ code: ran.code, signal: ran.signal, truncated: ran.truncated, timedOut: ran.timedOut }).toEqual({ code: 3, signal: null, truncated: false, timedOut: false })
    expect(ran.stdout.toString()).toBe('out')
    expect(ran.stderr.toString()).toBe('err')
  })

  it('starts it with exactly the environment given, nothing of hetu\'s own', async () => {
    const cwd = await temp()
    process.env.HETU_TEST_SECRET = 'leaked'
    process.env.HETU_TEST_NAMED = 'named'
    try {
      const env = withDeclared(baseEnv(), ['HETU_TEST_NAMED'])
      const ran = await runClean(node, print('process.stdout.write(JSON.stringify(process.env))'), { cwd, env, maxOutput: 65536 })
      const seen = JSON.parse(ran.stdout.toString()) as Record<string, string>
      expect(seen.HETU_TEST_NAMED).toBe('named')
      expect(seen.HETU_TEST_SECRET).toBeUndefined()
      // macOS gives every process one variable of its own
      const names = Object.keys(seen).filter(name => name !== '__CF_USER_TEXT_ENCODING').map(name => name.toUpperCase()).sort()
      expect(names).toEqual(Object.keys(env).map(name => name.toUpperCase()).sort())
      for (const name of ['HOME', 'APPDATA', 'NODE_OPTIONS', 'PATHEXT']) expect(Object.keys(seen).map(key => key.toUpperCase())).not.toContain(name)
      // hetu's own PATH never arrives unnamed: none at all, or on Windows System32 alone
      const lookup = Object.entries(seen).find(([name]) => name.toUpperCase() === 'PATH')?.[1]
      expect(lookup).toBe(win ? path.join(seen.SystemRoot ?? seen.SYSTEMROOT, 'System32') : undefined)
    } finally {
      delete process.env.HETU_TEST_SECRET
      delete process.env.HETU_TEST_NAMED
    }
  })

  it('runs in the folder given', async () => {
    const cwd = await temp()
    const ran = await runClean(node, print('process.stdout.write(process.cwd())'), { cwd, env: baseEnv(), maxOutput: 4096 })
    expect(await realpath(ran.stdout.toString())).toBe(cwd)
  })

  it('hands each argument over as it is, with no shell to read it', async () => {
    const cwd = await temp()
    const args = ['& echo pwned', '$(whoami)', '%PATH%', '`id`', 'a b', '"quoted"', '', 'x;y', '>out.txt', 'tail\\']
    const ran = await runClean(node, [...print('process.stdout.write(JSON.stringify(process.argv.slice(1)))'), ...args], { cwd, env: baseEnv(), maxOutput: 4096 })
    expect(JSON.parse(ran.stdout.toString())).toEqual(args)
  })

  it('writes the input to its stdin and closes it, and closes it at once with none', async () => {
    const cwd = await temp()
    const echo = print('let all = ""; process.stdin.on("data", piece => { all += piece }).on("end", () => process.stdout.write(`[${all}]`))')
    expect((await runClean(node, echo, { cwd, env: baseEnv(), maxOutput: 4096, input: 'line one\nline two' })).stdout.toString()).toBe('[line one\nline two]')
    expect((await runClean(node, echo, { cwd, env: baseEnv(), maxOutput: 4096, input: Buffer.from([0xff, 0x00, 0x41]) })).stdout.length).toBeGreaterThan(2)
    expect((await runClean(node, echo, { cwd, env: baseEnv(), maxOutput: 4096 })).stdout.toString()).toBe('[]')
  })

  it('keeps output up to the cap, says more was dropped and lets the program end', async () => {
    const cwd = await temp()
    const ran = await runClean(node, print('process.stdout.write("x".repeat(100000)); process.stderr.write("y".repeat(10))'), { cwd, env: baseEnv(), maxOutput: 1000 })
    expect(ran.stdout.length).toBe(1000)
    expect(ran.stderr.length).toBe(10)
    expect(ran.truncated).toBe(true)
    expect(ran.code).toBe(0)
  })

  it('ends a program still running at the deadline', async () => {
    const cwd = await temp()
    const started = Date.now()
    const ran = await runClean(node, print('setInterval(() => {}, 1000)'), { cwd, env: baseEnv(), maxOutput: 1024, deadline: Date.now() + 300 }) // a deadline the program, which never ends, must run into, so it is short on purpose
    expect(ran.timedOut).toBe(true)
    expect(ran.code === null || ran.code !== 0).toBe(true)
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('ends a program when its signal is aborted, and starts none on a signal already aborted', async () => {
    const cwd = await temp()
    const stop = new AbortController()
    const running = runClean(node, print('setInterval(() => {}, 1000)'), { cwd, env: baseEnv(), maxOutput: 1024, signal: stop.signal })
    setTimeout(() => stop.abort(), 200) // the program, which never ends, runs a while before the abort reaches it
    expect((await running).code === 0).toBe(false)
    await expect(runClean(node, print('process.exit(0)'), { cwd, env: baseEnv(), maxOutput: 1024, signal: stop.signal })).rejects.toThrow()
  })

  it('rejects for a program that can\'t start', async () => {
    const cwd = await temp()
    await expect(runClean(path.join(cwd, win ? 'missing.exe' : 'missing'), [], { cwd, env: baseEnv(), maxOutput: 1024 })).rejects.toThrow()
  })
})

describe('a program whose own child outlives it', () => {
  // The child holds the program's stdout and stderr open for four seconds after the program has ended
  const leaves = (more = '') => [
    '-e', `require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 4000)'], { stdio: 'inherit', detached: true, cwd: require('node:os').tmpdir() }).unref(); process.stdout.write('done');${more}`,
  ]

  it('answers once the program ends, not once the child lets go of its output', async () => {
    const cwd = await temp()
    const began = Date.now()
    const ran = await runClean(process.execPath, leaves(), { cwd, env: baseEnv(), maxOutput: 1024 })
    expect(Date.now() - began).toBeLessThan(2500)
    expect([ran.code, ran.stdout.toString('utf8'), ran.timedOut]).toEqual([0, 'done', false])
  })

  it('answers at the deadline for a program ended there, its child still running', async () => {
    const cwd = await temp()
    const began = Date.now()
    const ran = await runClean(process.execPath, leaves(' setInterval(() => {}, 1000)'), { cwd, env: baseEnv(), maxOutput: 1024, deadline: Date.now() + 500 }) // a deadline the program's child must outlast, so it is short on purpose
    expect(Date.now() - began).toBeLessThan(2500)
    expect(ran.timedOut).toBe(true)
  })

  afterEach(() => { vi.useRealTimers() })

  // As a close of history ends Git for Windows' small git.exe and not the real one it started. Detached, since node ends
  // a child that isn't with its parent on Windows. The child gives up by itself after a minute, for a test that failed.
  // Both scripts are fixed text and get the paths, and the first the second's script, as arguments
  it.each(['its signal', 'the deadline'])('tells once the child of a program ended by %s has let go too, and not before', async by => {
    const cwd = await temp()
    const [up, release] = [path.join(cwd, 'up'), path.join(cwd, 'release')]
    const child = "const [, up, release] = process.argv; let n = 0; const wait = () => (n++ > 3000 || require('node:fs').existsSync(release) ? process.exit(0) : setTimeout(wait, 20)); wait(); require('node:fs').writeFileSync(up, '')"
    const parent = "require('node:child_process').spawn(process.execPath, ['-e', ...process.argv.slice(1)], { stdio: 'inherit', detached: true, cwd: require('node:os').tmpdir() }); setInterval(() => {}, 1000)"
    const stop = new AbortController()
    let over: Promise<void> | null = null
    // The deadline's timer moves by hand, so it runs out once the child is up however slow the machine
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const running = runClean(process.execPath, ['-e', parent, child, up, release], {
      cwd, env: baseEnv(), maxOutput: 1024, signal: stop.signal, left: promise => { over = promise },
      ...(by === 'the deadline' ? { deadline: Date.now() + CORE_ANSWER } : {}),
    })
    await expect.poll(() => access(up).then(() => true, () => false), { timeout: CORE_ANSWER }).toBe(true)
    if (by === 'the deadline') vi.advanceTimersByTime(CORE_ANSWER)
    vi.useRealTimers()
    if (by === 'its signal') stop.abort()
    expect((await running).timedOut).toBe(by === 'the deadline')
    let told = false
    expect(over).not.toBeNull()
    void over!.then(() => { told = true })
    // Long enough for a promise that didn't wait for the child to have resolved
    await new Promise(resolve => setTimeout(resolve, 200))
    expect(told).toBe(false)
    await writeFile(release, '')
    await expect.poll(() => told, { timeout: CORE_ANSWER }).toBe(true)
  })

  it('tells of nothing left for a program that ends by itself, whether a child of it runs on or not', async () => {
    const cwd = await temp()
    let left = 0
    for (const args of [leaves(), ['-e', 'process.stdout.write("done")']]) {
      const ran = await runClean(process.execPath, args, { cwd, env: baseEnv(), maxOutput: 1024, left: () => { left++ } })
      expect(ran.stdout.toString('utf8')).toBe('done')
    }
    expect(left).toBe(0)
  })
})

describe('a path the way Windows opens it', () => {
  it('drops the dots and spaces at the end of each name on Windows and keeps . and ..', () => {
    expect(asOpened('C:\\notes.\\a.md. ', 'win32')).toBe('C:\\notes\\a.md')
    expect(asOpened('..\\..\\storage. .\\x', 'win32')).toBe('..\\..\\storage\\x')
    expect(asOpened('C:/a /b./c', 'win32')).toBe('C:/a/b/c')
    expect(asOpened('/notes./a.md', 'linux')).toBe('/notes./a.md')
  })

  it('takes every share as one, the UNC forms included, and the local long forms as none', () => {
    for (const file of ['\\\\localhost\\C$\\x', '//server/share/x', '\\\\?\\UNC\\server\\share', '\\\\.\\pipe\\x', '/\\server\\x']) {
      expect(throughShare(file, 'win32'), file).toBe(true)
    }
    for (const file of ['C:\\x', '\\\\?\\C:\\x', '\\\\.\\C:\\x', '\\x', 'x']) expect(throughShare(file, 'win32'), file).toBe(false)
    expect(throughShare('//server/share', 'linux')).toBe(false)
  })
})

// Git for Windows' launcher in cmd or bin and the git it starts, laid out as its installer does (EP-23.26). The strings are
// those of git-wrapper.c in git-for-windows/MINGW-packages: the folder named when it is built, or in one of before 2026
// put together as it runs
describe('the git behind the launcher', () => {
  const [ucrt, mingw, older] = ['UCRT64\\bin', 'MINGW64\\bin', 'mingw%d\\bin']
  const says = 'Top-level not found: %s\n'
  // A program for Windows with these strings in it, 64-bit x86 unless told otherwise
  const bytesOf = (strings: readonly string[], machine = 0x8664) => {
    const head = Buffer.alloc(256)
    head.write('MZ')
    head.writeUInt32LE(128, 60)
    head.write('PE\0\0', 128)
    head.writeUInt16LE(machine, 132)
    return Buffer.concat([head, ...strings.map(each => Buffer.from(`${each}\0`, 'utf16le'))])
  }
  const put = async (dir: string, bytes: Buffer, name = 'git.exe') => {
    const file = await program(dir, name)
    await writeFile(file, bytes)
    return file
  }
  // An install with the launcher given and a git in each folder named
  const install = async (launcher: Buffer, systems: readonly string[], folder = 'cmd') => {
    const root = await temp()
    const found = await put(path.join(root, folder), launcher)
    for (const system of systems) await program(path.join(root, system, 'bin'), 'git.exe')
    return { root, found, git: (system: string) => path.join(root, system, 'bin', 'git.exe') }
  }
  const behind = (found: string, outside: readonly string[] = [], platform: NodeJS.Platform = 'win32') => behindLauncher(found, { outside, platform })

  it.each(['cmd', 'bin'])('is the one a launcher in %s names, whichever others lie beside it', async folder => {
    // A launcher from 2.56 also holds the old folder's name, for a path that still leads there
    for (const [strings, system] of [[[ucrt, '\\mingw64\\bin'], 'ucrt64'], [[mingw], 'mingw64'], [[older], 'mingw64']] as const) {
      const { found, git } = await install(bytesOf([says, ...strings]), ['ucrt64', 'mingw64'], folder)
      expect(await behind(found)).toBe(git(system))
    }
  })

  it('is never one an attacker puts beside a git.exe that is no launcher, in a folder they can\'t write in', async () => {
    const others = [
      bytesOf([]), bytesOf([says]), bytesOf([ucrt]), bytesOf([mingw]), bytesOf(['ucrt64\\bin', says]),
      Buffer.concat([bytesOf([]).subarray(2), bytesOf([says, ucrt])]), Buffer.from('MZ'), Buffer.alloc(0),
    ]
    for (const bytes of others) {
      for (const planted of [['ucrt64'], ['mingw64'], ['ucrt64', 'mingw64']]) {
        const { root, found } = await install(bytes, planted, 'bin')
        // A marker of theirs is no proof either
        for (const marker of [...planted, '.']) await put(path.join(root, marker), bytesOf([says, ucrt]), 'git-wrapper.exe')
        expect(await behind(found)).toBe(found)
      }
    }
  })

  it('is never one an attacker puts in ucrt64 beside a launcher that starts the git in mingw64', async () => {
    for (const name of [mingw, older]) {
      const planted = await install(bytesOf([says, name]), ['ucrt64'])
      expect(await behind(planted.found)).toBe(planted.found)
    }
  })

  it('is the program found where the git it names is not there, may not run or lies in a folder nothing may run from', async () => {
    const none = await install(bytesOf([says, ucrt]), ['mingw64'])
    expect(await behind(none.found)).toBe(none.found)
    const { root, found, git } = await install(bytesOf([says, ucrt]), ['ucrt64'])
    expect(await behind(found, [path.join(root, 'ucrt64')])).toBe(found)
    expect(await behind(found, [], 'darwin')).toBe(found)
    expect(await behind(found)).toBe(git('ucrt64'))
  })

  it('is the program found where a link leads the folder into one nothing may run from', async () => {
    const { root, found } = await install(bytesOf([says, ucrt]), [])
    const notes = await temp()
    await program(path.join(notes, 'bin'), 'git.exe')
    await symlink(notes, path.join(root, 'ucrt64'), 'junction')
    expect(await behind(found, [notes])).toBe(found)
  })

  it('is the program found for a launcher that names two folders, one for another processor and one for ARM', async () => {
    for (const bytes of [bytesOf([says, ucrt, mingw]), bytesOf([says, older], 0x14c), bytesOf([says, mingw], 0xaa64), bytesOf([says, 'CLANGARM64\\bin'])]) {
      const { found } = await install(bytes, ['ucrt64', 'mingw64'])
      expect(await behind(found)).toBe(found)
    }
    // An older launcher starts the git of an ARM folder where there is one and the machine is ARM
    for (const arm of ['clangarm64', 'arm64']) {
      const { found } = await install(bytesOf([says, older]), ['mingw64', arm])
      expect(await behind(found)).toBe(found)
    }
  })

  it('is the program found for one in mingw64, whose launcher starts a git from a folder further up', async () => {
    const root = await temp()
    const found = await put(path.join(root, 'mingw64', 'bin'), bytesOf([says, ucrt]))
    await program(path.join(root, 'mingw64', 'ucrt64', 'bin'), 'git.exe')
    expect(await behind(found)).toBe(found)
  })

  it('is the program found for one too large to be the launcher, for one of another name and for one in another folder', async () => {
    const launcher = bytesOf([says, ucrt])
    const large = await install(Buffer.concat([launcher, Buffer.alloc(1024 * 1024)]), ['ucrt64'])
    expect(await behind(large.found)).toBe(large.found)
    const { root } = await install(launcher, ['ucrt64'])
    for (const other of [await put(path.join(root, 'cmd'), launcher, 'tool.exe'), await put(path.join(root, 'shims'), launcher)]) {
      expect(await behind(other)).toBe(other)
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('is the program found where the launcher can\'t be read', async () => {
    const { found } = await install(bytesOf([says, ucrt]), ['ucrt64'])
    await chmod(found, 0o111)
    expect(await behind(found)).toBe(found)
  })
})
