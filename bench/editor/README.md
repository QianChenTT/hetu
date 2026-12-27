# Editor window bench

The editor window's real page (`core/frontend/editor/`) in a plain browser, with a fake core behind the preload's bridge (`window-bridge.ts`) and behind each plugin's port. esbuild bundles it and serves it with live reload. Nothing here is shipped or packaged

```
node bench/editor/serve.ts 5178
```

Then open `http://127.0.0.1:5178/`. Each state is a link. The frame starts at 1280 × 800 and is resized by its bottom right corner or by the size buttons. `reset` starts the state again. A state opened on its own, as `editor.html?state=fresh`, fills the browser window

Needs `hetu-plugins` beside this repo, or `HETU_PLUGINS`, with `npm run build` run once there, for the manifests and hidden-marks' built worker. That repo is only read. Without it the bench's look runs are skipped

## Files

`states.ts` holds the states, `seed.ts` the notes, `fake-core.ts` is the fake core (grants and locks, over the SDK's memory luoshu and storage), `bridge.ts` puts it behind `window.hetu`, `window.ts` answers the window's own buttons, `plugins.ts` hosts the plugins' ports, `drive.ts` does a state's steps, `frame.ts` is the page's entry, `grid.ts` starts the page on the grid for the states marked `grid`, `shapes.ts` is the size and side their views ask for and `serve.ts` the server

## Real

- The whole editor page: its editors, layout, views menu, raw view, banner, note bar, drafts and saves
- hidden-marks' own built worker, in a Web Worker, drawing through the real editor bridge

## Faked

- The core. Every reload starts from the state again
- Every other plugin: no worker and no frame. Its manifest is read for its title and grants and its pane says `bench stand-in`
- Opening notes: a plugin `bench` with no view opens the state's notes through `editor.open`. The first is the one in front

| Call | What the fake does |
|---|---|
| `events.subscribe` | answers `{ standing: [] }`. A path event reaches a plugin that may read or list the path, which is simpler than the core's router. A subscriber to `core.window` is told whether the window is maximized |
| `core.status` | a healthy status, with what the state sets |
| `core.views` | each plugin with views or a theme as its manifest writes them, always running, with no frame named but in `grid-frames`, `grid-tabs-frames`, `grid-queue` and `grid-eight-frames`. A grid state adds the sizes and sides in `shapes.ts`, invented, and gives hidden-marks' settings a window |
| `gate.reach` | from the manifest's capability paths, matched as the core matches a scope. Unlike the core, `ui.read` alone counts as a read, since a person's press on a plugin's node can't be made here |
| `luoshu.read` `list` `write` `remove` `move` | the SDK's memory luoshu (`core/sdk/testing/memory.ts`), which the contract cases run, behind the bench's grants and `locked` for a path the state locks. A plugin's move needs read on the note it leaves. Paths are taken as written |
| `storage.*` `cache.*` | the SDK's memory storage, a space per caller with hetu's quotas and key rules |
| `lock.clear` | frees the paths for the window |
| `editor.image` | a data URL for an image path the plugin reads: a drawing that names it, or one that fails to load where no file is. The core serves the image's bytes, and only to a plugin with a `ui` item |
| `editor.theme` `frameGone` `focusTaken` `viewKeys` `shortcuts` `draftsKept`, `app.openSecurity` | answers and does nothing |
| `app.minimize` `maximize` `close` | a cover over the page, the frame filling its room or `core.quitting` |
| anything else | refused `unavailable`, with a yellow `bench: not modelled` line in the window. A look run fails on it, naming the call |

## The grid

hetu's own page draws the columns, so only a state marked `grid` draws the windows in a grid. `?door=` with one of the names in `grid.ts` makes the grid answer the page badly in one way, and the plain layout stands in. In `grid-frames` two plugins' views, and in `grid-tabs-frames` one, are frames of `pane.html`, served from another site as a plugin's own page is, which keep the name of every event they hear. No main stands behind them, so nothing drops a key headed for one. `core/test/look/grid.look.ts`, `grid-moves.look.ts`, `grid-drag.look.ts`, `grid-map.look.ts`, `grid-hears.look.ts`, `grid-queue.look.ts` and `grid-queue-acts.look.ts` press, drag and type in these states. In `grid-queue` the two framed views wait and were not opened since the start, as all of `grid-queue-eight` do

## Not here

- Plugin frames, the trusted window and what main does with the window's input: presses and keys pushed to the page, the content security policy, the edited dot, quit
- A press the page takes only from a person, such as picking a tab, can be tried by hand in the frame and no state does it
- On a Mac browser the page draws no window buttons, as the app does on macOS, so `maximized` looks like any window there

## Tests

The fake core, its contract cases and the page copy, from the repo root. `npm test` runs them after core's:

```
node_modules/.bin/vitest run --root bench/editor
```

The harness's own tests and two of the bench's (its end marker and its live reload), from `core/`:

```
node build/main.ts && ../node_modules/.bin/vitest run --config test/look/vitest.config.ts rest reload bench
```

The look run over every state at three sizes, checked for movement with no input, blank stretches, cut text and tab picking. It takes over 20 minutes and runs only with `HETU_EDITOR_LOOK` set. **The whole run fails today**, on the page as it is: tab names, the title of a very long name and one menu name are cut, and things outside the note move as a tab is picked. A failure past those is new:

```
node build/main.ts && HETU_EDITOR_LOOK=1 ../node_modules/.bin/vitest run --config test/look/vitest.config.ts editor.look
```

Each starts its own bench server on a free port from 5259, so one served by hand keeps running beside them. Both open quiet Electron windows off the screen. `HETU_LOOK_CHROME=<path to Chrome>` runs them in a headless Chrome instead and then needs no build
