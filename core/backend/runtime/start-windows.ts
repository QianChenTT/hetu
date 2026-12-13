import type { StoppedMode } from '../../api/actions.ts'

// What the windows at start need from the plugins manager
export type StartingCore = {
  start(): Promise<void>
  // up once the core modules are up, ended once the start ended before that
  pastCore(): Promise<'up' | 'ended'>
  stopped(): StoppedMode | null
}

// What the windows at start need from main
export type StartingMain = {
  quitting(): boolean
  onStopped(mode: StoppedMode): void
  editorShown(): boolean
  openEditor(): void
  ready(): void
}

// The windows main opens at start. The editor shows once the core modules are up, while the door and the plugin
// folder's plugins start behind it, so a plugin that never says ready holds only itself. An editor already open is
// used as it is. A start that ended before the core was up opens what it opened before the editor came early: nothing
// on a throw, which rejects to the caller, the stopped mode for a control that failed, or the editor. What waits on the
// plugin folder's scan, the updater and the startup flow, comes once the start ended
export async function startWindows(core: StartingCore, main: StartingMain): Promise<void> {
  const starting = core.start()
  // Awaited below, where its throw reaches the caller. Until then a throw has no one waiting on it
  starting.catch(() => {})
  const past = await core.pastCore()
  if (past === 'up' && !main.quitting() && !main.editorShown()) main.openEditor()
  await starting
  if (main.quitting()) return
  const stopped = core.stopped()
  // A stop once the core was up is told by the plugins manager's own failure, so only one before it is told here
  if (stopped !== null) {
    if (past === 'ended') main.onStopped(stopped)
    return
  }
  if (!main.editorShown() && past === 'ended') main.openEditor()
  main.ready()
}
