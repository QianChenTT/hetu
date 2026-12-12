import path from 'node:path'

// The folder a space has under storage/ or cache/ in the data folder. The storage provider and the plugins manager's
// clears both reach it here, so the layout has one definition
export function spaceFolder(dataDir: string, kind: 'storage' | 'cache', space: string): string {
  return path.join(dataDir, kind, space)
}
