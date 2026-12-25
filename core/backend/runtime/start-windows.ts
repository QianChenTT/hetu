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
  // Called once: when the core is up, or at the end of a start that ended before that with no stop
  coreUp(): void
  ready(): void
}

// The windows main opens at start. The editor shows once the core modules are up, while the door and the plugin
// folder's plugins start behind it, so a plugin that never says ready holds only itself. An editor already open is
// used as it is. The updater's first check needs nothing from a plugin, so it starts with the core up too. A start
// that ended before the core was up opens what it opened before the editor came early: nothing on a throw, which
// rejects to the caller, the stopped mode for a control that failed, or the editor. The startup flow reads the plugin
// folder's scan, so it comes once the start ended
export async function startWindows(core: StartingCore, main: StartingMain): Promise<void> {
  const starting = core.start()
  // Awaited below, where its throw reaches the caller. Until then a throw has no one waiting on it
  starting.catch(() => {})
  const past = await core.pastCore()
  const showAndCheck = () => {
    if (!main.editorShown()) main.openEditor()
    main.coreUp()
  }
  if (past === 'up' && !main.quitting()) showAndCheck()
  await starting
  if (main.quitting()) return
  const stopped = core.stopped()
  // A stop once the core was up is told by the plugins manager's own failure, so only one before it is told here
  if (stopped !== null) {
    if (past === 'ended') main.onStopped(stopped)
    return
  }
  if (past === 'ended') showAndCheck()
  main.ready()
}
