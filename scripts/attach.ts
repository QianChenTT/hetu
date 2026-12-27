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
import { rmSync } from 'node:fs'
import { createServer } from 'node:net'
import path from 'node:path'
import { parseArgs as parseFlags } from 'node:util'
import { executableIn } from '../core/build/package.ts'
import { drivenOutDir, readBuildStamp } from '../core/test/tier0/provenance.ts'

const repo = path.join(import.meta.dirname, '..')
export const DEFAULT_PORT = 9230
const TRUSTED_WINDOW_WAIT_MS = 10_000
const ENDPOINT_WAIT_MS = 10_000
export const DRIVEN_OUT = path.join(repo, 'dist-package', 'driven')

export type Options = { port: number, driven: boolean, seed: boolean, data: string | undefined }

// Only the source and the unlocked driven build can be named: any other flag, a path to an app among them, is refused
export function parseArgs(argv: readonly string[]): Options {
  let values
  try {
    ({ values } = parseFlags({
      args: [...argv],
      options: { driven: { type: 'boolean' }, seed: { type: 'boolean' }, port: { type: 'string' }, data: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    }))
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}: attach starts the source or, with --driven, the unlocked driven build, nothing else`)
  }
  let port = DEFAULT_PORT
  if (values.port !== undefined) {
    port = Number(values.port)
    if (!/^\d+$/.test(values.port) || port < 1 || port > 65535) throw new Error(`--port needs a number from 1 to 65535, not ${values.port}`)
  }
  return { port, driven: values.driven === true, seed: values.seed === true, data: values.data === undefined ? undefined : path.resolve(values.data) }
}

// 1 when the caller says 1, otherwise hidden: never a launch with neither
export const quietMode = (env: Record<string, string | undefined>): '1' | 'hidden' => env.HETU_QUIET_WINDOWS === '1' ? '1' : 'hidden'

// The two variables the e2e helpers read at import, as this run sets them. A run from the source drops an inherited
// HETU_E2E_APP, which would start whatever build it names, a locked one included. undefined means unset
export function launchEnv(
  options: Options, env: Record<string, string | undefined>, drivenApp: () => string = () => executableIn(drivenOutDir(DRIVEN_OUT)),
): { HETU_E2E_APP: string | undefined, HETU_QUIET_WINDOWS: '1' | 'hidden' } {
  return {
    HETU_E2E_APP: options.driven ? drivenApp() : undefined,
    HETU_QUIET_WINDOWS: quietMode(env),
  }
}

// Resolves when nothing listens on the port, so a taken one fails here and not as a launch that silently has no port
export function assertPortFree(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.once('error', (err: NodeJS.ErrnoException) => reject(new Error(err.code === 'EADDRINUSE'
      ? `port ${port} is taken: stop what uses it or pass --port <n>`
      : `port ${port} can't be used: ${err.message}`)))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve()))
  })
}

// Answers once the app's debugging port serves its version, which a build that refused the switch never does
async function endpointAnswers(port: number, until: (check: () => Promise<boolean> | boolean, ms?: number) => Promise<void>): Promise<void> {
  const answers = () => fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(1000) }).then(response => response.ok, () => false)
  await until(answers, ENDPOINT_WAIT_MS).catch(() => {
    throw new Error(`nothing answers on http://127.0.0.1:${port}/json/version: the build refused the debugging port, as a locked build does`)
  })
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2))
  await assertPortFree(options.port)
  if (options.driven) {
    // Best effort: only npm run tier0 writes the stamp, npm run package:driven writes none, so a missing stamp passes.
    // An unlocked build is the one that takes the switch, and the launch below checks that the port answers
    const stamp = await readBuildStamp(DRIVEN_OUT).catch(() => null)
    if (stamp?.locked === true) throw new Error(`${DRIVEN_OUT} is a locked build and refuses a debugging port: run npm run tier0 to pack an unlocked one`)
  } else {
    const built = spawnSync('npm run build:main', { cwd: repo, shell: true, stdio: 'inherit' })
    if (built.status !== 0) throw new Error('npm run build:main failed')
  }
  // The helpers read both variables when they load, so they load after these are set
  for (const [name, value] of Object.entries(launchEnv(options, process.env))) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  const { cleanup, editorPage, launch, pageAt, setUp, temp, until, writeOpener } = await import('../core/test/e2e/helpers.ts')
  const dataDir = options.data ?? await temp()
  // Playwright hears Ctrl+C too and ends the process, at times before cleanup got to the folder
  if (options.data === undefined) process.once('exit', () => rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 }))
  if (options.seed) {
    await setUp(dataDir)
    await writeOpener(dataDir)
    if (options.data !== undefined) console.log(`attach: --seed wrote the plugins into ${dataDir}, which is kept`)
  }
  let stopping = false
  let ready = false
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
    app.process().once('exit', () => {
      if (!ready) console.error('attach: hetu exited before it was ready')
      void stop(ready ? 0 : 1)
    })
    const editor = await editorPage(app)
    // The trusted window opens by itself at a first start. A folder with plugins installed leaves it closed until the
    // shell's own button asks, so the script waits for it and asks the way a person does only if it has not opened
    const trusted = () => app.windows().some(page => page.url() === 'hetu://trusted/')
    await until(trusted, TRUSTED_WINDOW_WAIT_MS).catch(() => {})
    if (!trusted()) await editor.locator('#security').click()
    await pageAt(app, 'hetu://trusted/')
    await endpointAnswers(options.port, until)
    ready = true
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
