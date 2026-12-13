// A dev-only way to let an agent drive a running hetu: `npm run attach` starts hetu through Playwright's _electron.launch
// with a fixed Chrome DevTools port, so this script keeps main (app.evaluate) while an agent attaches over CDP at the
// same time, for example the Playwright MCP with --cdp-endpoint. It prints the endpoint and the data folder once both
// windows exist and holds until Ctrl+C or the app quits, then closes hetu and removes a data folder it made
//
// It starts the source (building main first) or, with --driven, the unlocked build dist-package/driven. It never runs
// against a locked build: the locked build refuses this switch on purpose (threat model row 63) and nothing here
// tries to get around that. Windows start quiet, as the tests run them
//   npm run attach -- [--driven] [--port <n>] [--seed] [--data <dir>]
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import path from 'node:path'
import { executableIn } from '../core/build/package.ts'
import { drivenOutDir, readBuildStamp } from '../core/test/tier0/provenance.ts'

const repo = path.join(import.meta.dirname, '..')
export const DEFAULT_PORT = 9230
const OPENS_BY_ITSELF_MS = 3000
export const DRIVEN_OUT = path.join(repo, 'dist-package', 'driven')

export type Options = { port: number, driven: boolean, seed: boolean, data: string | undefined }

// Only the source and the unlocked driven build can be named: any other flag, a path to an app among them, is refused
export function parseArgs(argv: readonly string[]): Options {
  const options: Options = { port: DEFAULT_PORT, driven: false, seed: false, data: undefined }
  for (let at = 0; at < argv.length; at++) {
    const arg = argv[at]!
    const value = () => {
      const next = argv[++at]
      if (next === undefined || next.startsWith('--')) throw new Error(`${arg} needs a value`)
      return next
    }
    if (arg === '--driven') options.driven = true
    else if (arg === '--seed') options.seed = true
    else if (arg === '--port') {
      const text = value()
      const port = Number(text)
      if (!/^\d+$/.test(text) || port < 1 || port > 65535) throw new Error(`--port needs a number from 1 to 65535, not ${text}`)
      options.port = port
    } else if (arg === '--data') options.data = path.resolve(value())
    else throw new Error(`unknown argument ${arg}: attach starts the source or, with --driven, the unlocked driven build, nothing else`)
  }
  return options
}

// 1 when the caller says 1, otherwise hidden: never a launch with neither
export const quietMode = (env: Record<string, string | undefined>): '1' | 'hidden' => env.HETU_QUIET_WINDOWS === '1' ? '1' : 'hidden'

// The driven build's executable on a platform, from the folder packed into
export const drivenExecutable = (outDir: string, platform: string = process.platform) => executableIn(outDir, platform)

// Resolves when nothing listens on the port, so a taken one fails here and not as a launch that silently has no port
export function checkPortFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', (err: NodeJS.ErrnoException) => reject(new Error(err.code === 'EADDRINUSE'
      ? `port ${port} is taken: stop what uses it or pass --port <n>`
      : `port ${port} can't be used: ${err.message}`)))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve()))
  })
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  process.env.HETU_QUIET_WINDOWS = quietMode(process.env)
  await checkPortFree(options.port)
  if (options.driven) {
    // An unlocked build only: a stamp saying locked is refused, and the helpers drive it as HETU_E2E_APP
    const stamp = await readBuildStamp(DRIVEN_OUT).catch(() => null)
    if (stamp?.locked === true) throw new Error(`${DRIVEN_OUT} is a locked build and refuses a debugging port: run npm run package:driven`)
    process.env.HETU_E2E_APP = drivenExecutable(drivenOutDir(DRIVEN_OUT))
  } else {
    const built = spawnSync('npm run build:main', { cwd: repo, shell: true, stdio: 'inherit' })
    if (built.status !== 0) throw new Error('npm run build:main failed')
  }
  // The helpers read HETU_E2E_APP when they load, so they load after it is set
  const { cleanup, editorPage, launch, pageAt, setUp, temp, writeOpener } = await import('../core/test/e2e/helpers.ts')
  const dataDir = options.data ?? await temp()
  if (options.seed) {
    await setUp(dataDir)
    await writeOpener(dataDir)
  }
  let stopping = false
  const stop = async (code: number) => {
    if (stopping) return
    stopping = true
    await cleanup()
    process.exit(code)
  }
  process.on('SIGINT', () => void stop(0))
  process.on('SIGTERM', () => void stop(0))
  try {
    const app = await launch(dataDir, {}, [`--remote-debugging-port=${options.port}`])
    app.process().once('exit', () => void stop(0))
    const editor = await editorPage(app)
    // The trusted window opens by itself at a first start. A folder with plugins installed leaves it closed until the
    // shell's own button asks, so the script asks the way a person does and both windows exist for the agent
    await editor.waitForTimeout(OPENS_BY_ITSELF_MS)
    if (!app.windows().some(page => page.url() === 'hetu://trusted/')) await editor.locator('#security').click()
    await pageAt(app, 'hetu://trusted/')
    console.log(`attach: endpoint http://127.0.0.1:${options.port} data ${dataDir}`)
  } catch (err) {
    await cleanup()
    throw err
  }
  await new Promise(() => {})
}

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(`attach: ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
