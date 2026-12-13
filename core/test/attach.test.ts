import { createServer } from 'node:net'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { executableIn } from '../build/package.ts'
import { assertPortFree, DEFAULT_PORT, launchEnv, parseArgs, quietMode } from '../../scripts/attach.ts'

// the attach script's parts that need no Electron: its arguments, the driven build's executable on each platform, the
// quiet mode and a taken port. Only the source and the unlocked driven build can be named, never a locked build

describe('attach arguments', () => {
  it('starts the source on the default port with nothing given', () => {
    expect(parseArgs([])).toEqual({ port: DEFAULT_PORT, driven: false, seed: false, data: undefined })
    expect(DEFAULT_PORT).toBe(9230)
  })

  it('reads every option', () => {
    const options = parseArgs(['--driven', '--seed', '--port', '9300', '--data', 'folder'])
    expect(options).toEqual({ port: 9300, driven: true, seed: true, data: path.resolve('folder') })
  })

  it.each(['0', '65536', '-1', '92x', '', '9.5'])('refuses the port %j', port => {
    expect(() => parseArgs(['--port', port])).toThrow('--port')
  })

  it('refuses an option with no value', () => {
    expect(() => parseArgs(['--port'])).toThrow()
    expect(() => parseArgs(['--data', '--seed'])).toThrow()
  })

  it.each([['--app', 'C:/Program Files/hetu/hetu.exe'], ['--packaged'], ['--locked'], ['--executable', 'hetu.exe'], ['hetu.exe']])('refuses anything but the source and the driven build: %j', (...argv) => {
    expect(() => parseArgs(argv)).toThrow('attach starts the source')
  })
})

describe('attach build and environment', () => {
  it('finds the driven executable per platform', () => {
    const out = path.join('out', 'win-unpacked')
    expect(executableIn(out, 'win32')).toBe(path.join(out, 'hetu.exe'))
    expect(executableIn(out, 'darwin')).toBe(path.join(out, 'hetu.app', 'Contents', 'MacOS', 'hetu'))
    expect(executableIn(out, 'linux')).toBe(path.join(out, 'hetu'))
  })

  it('starts the driven build from its executable and the source with no app variable, an inherited one included', () => {
    const inherited = { HETU_E2E_APP: 'C:/locked/hetu.exe' }
    expect(launchEnv(parseArgs(['--driven']), inherited, () => 'out/hetu.exe').HETU_E2E_APP).toBe('out/hetu.exe')
    expect(launchEnv(parseArgs([]), inherited).HETU_E2E_APP).toBeUndefined()
    expect(launchEnv(parseArgs([]), {}).HETU_E2E_APP).toBeUndefined()
  })

  it('shows the windows on another display only when the caller says exactly 1', () => {
    expect(quietMode({ HETU_QUIET_WINDOWS: '1' })).toBe('1')
    for (const value of [undefined, '', 'hidden', '0', 'true', 'yes']) expect(quietMode({ HETU_QUIET_WINDOWS: value })).toBe('hidden')
    expect(quietMode({})).toBe('hidden')
  })
})

describe('attach port', () => {
  it('fails clearly when the port is taken and passes when it is free', async () => {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    await expect(assertPortFree(port)).rejects.toThrow(`port ${port} is taken`)
    await new Promise<void>(resolve => server.close(() => resolve()))
    await expect(assertPortFree(port)).resolves.toBeUndefined()
  })
})
