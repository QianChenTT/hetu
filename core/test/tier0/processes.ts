// Which process listens on a port and which process started another, read from the OS. Each ask leaves this process free
// while it runs, as PowerShell can take seconds to start and Playwright, in the same process, has to answer each page and
// worker the app opens before it runs. A plugin's worker held longer than its start may take is ended by hetu
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const windows = process.platform === 'win32'
const run = promisify(execFile)
const said = async (file: string, args: readonly string[]) => {
  const { stdout, stderr } = await run(file, args, { encoding: 'utf8' })
  return { line: stdout.trim().split('\n')[0]!.trim(), stderr: stderr.trim() }
}
const powershell = (command: string) => said('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command])

// PowerShell can write an error and still exit 0, so what it wrote to stderr is part of the failure
const pid = ({ line, stderr }: Awaited<ReturnType<typeof said>>) => {
  if (!/^\d+$/.test(line)) throw new Error(`no process id read: ${line}${stderr && `\nstderr: ${stderr}`}`)
  return Number(line)
}

export const listenerOn = async (port: number): Promise<number> => pid(await (windows
  ? powershell(`(Get-NetTCPConnection -State Listen -LocalPort ${port}).OwningProcess`)
  : said('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'])))
export const parentOf = async (child: number): Promise<number> => pid(await (windows
  ? powershell(`(Get-CimInstance Win32_Process -Filter 'ProcessId=${child}').ParentProcessId`)
  : said('ps', ['-o', 'ppid=', '-p', String(child)])))
