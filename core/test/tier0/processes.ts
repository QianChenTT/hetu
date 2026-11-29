// Which process listens on a port and which process started another, read from the OS
import { execFileSync } from 'node:child_process'

const windows = process.platform === 'win32'
const said = (file: string, args: readonly string[]) => execFileSync(file, args, { encoding: 'utf8' }).trim().split('\n')[0]!.trim()
const powershell = (command: string) => said('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command])

const pid = (text: string) => {
  if (!/^\d+$/.test(text)) throw new Error(`no process id read: ${text}`)
  return Number(text)
}

export const listenerOn = (port: number): number => pid(windows
  ? powershell(`(Get-NetTCPConnection -State Listen -LocalPort ${port}).OwningProcess`)
  : said('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']))
export const parentOf = (child: number): number => pid(windows
  ? powershell(`(Get-CimInstance Win32_Process -Filter 'ProcessId=${child}').ParentProcessId`)
  : said('ps', ['-o', 'ppid=', '-p', String(child)]))
