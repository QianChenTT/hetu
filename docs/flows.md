# hetu flows

Five paths through the core, drawn from the code as it is built. Each flow says what starts it and what ends it, shows a sequence diagram with the refusals that matter, lists the call path one step per line with the file and the function and gives the places a change to that path usually goes wrong.

Every path is relative to the repo root. A step names a function, class or constant, never a line number. A step marked **not built** is shown where the code leaves a gap.

- [How to read hetu's code](#how-to-read-hetus-code)
- [Flow 1: a plugin's call to a provider](#flow-1-a-plugins-call-to-a-provider)
- [Flow 2: the editor saving a note](#flow-2-the-editor-saving-a-note)
- [Flow 3: a grant change and its Confirm](#flow-3-a-grant-change-and-its-confirm)
- [Flow 4: boot to ready](#flow-4-boot-to-ready)
- [Flow 5: an MCP client's call under a pair](#flow-5-an-mcp-clients-call-under-a-pair)

## How to read hetu's code

### The `header.ts` door per folder

Each folder under `core/backend` that others depend on has a `header.ts` holding only types, interfaces and constants: what the module offers. The implementation sits beside it. Other folders import the header, never the implementation. This is an interface kept apart from its class, as a Java interface is, so tests can hand in a fake and the import rules can be checked.

Example: `core/backend/flood-control/header.ts` declares `FloodControl` (`admit`, `acquire`, `release`). `core/backend/flood-control/flood-control.ts` implements it in `createFloodControl`. The router reads only the header's types (`core/backend/router/context.ts` imports `Counted`).

### `wire.ts` connecting parts that need each other

`core/backend/wire.ts` and `core/backend/main.ts` are the only files that import implementations and build the parts. Two parts that need each other can't both be built first, so `wireCore` keeps a `parts` holder whose fields start `null` and fills them as each part is built. The closures handed out read `parts.router?.…` at call time, not at build time.

Example: `core/backend/wire.ts` `wireCore` makes the holder. Its `publish` option for luoshu is a closure that reaches the router once it exists, and `router.read(pluginsManager)` hands the router the plugins manager's table.

### zod schemas in `core/api` as the contract

`core/api` holds the data every part agrees on, written as zod schemas. A zod schema is a runtime parser: `schema.safeParse(value)` answers `{ success, data }` and never throws. Anything that crosses a trust boundary is parsed once at the edge by one of these schemas and read as typed data after.

Example: `core/api/envelope.ts` `callEnvelope` is the exact fields of a call. The router parses every incoming call with it in `core/backend/router/shape.ts` `shape`. Each provider action's arguments have their own schema in `providerTable` in `core/api/actions.ts`, applied in `core/backend/router/shape.ts` `shape`.

### The grants snapshot

The plugins manager owns every grant. On each change it builds a numbered, frozen copy of what every plugin holds, the grants snapshot. It pushes that snapshot to the gate. The gate answers each decision with the number of the snapshot it decided on (`view`). The router refuses any answer whose number is not the current one, so a decision made on old grants never lets a call on.

Example: the shape is `GrantsSnapshot` in `core/api/policy-jobs.ts`. It is built by `grantsSnapshot` in `core/backend/plugins-manager/changes.ts`, numbered by `n` in `bump` in `core/backend/plugins-manager/base.ts` and compared in `decideFor` in `core/backend/router/provide.ts`.

### The abort signal on a call

Each open call holds an `AbortController` (`ended`). The call object handed to a provider or a plugin's handler carries its `signal`. It aborts when the call ends for any reason: answered, timed out, cancelled or revoked by a new grants snapshot. A provider that can stop listens to it, one that can't finishes and answers as it would.

Example: `core/backend/router/open-calls.ts` makes the controller in `admitted`. `finish` aborts it and so does `revoke`. `core/backend/providers/exec/exec.ts` kills a running command on it.

### The numbered steps in the router

Comments in `core/backend/router` number the steps of one call. The numbers help match code to the flows below:

| Step | Where |
|---|---|
| 1 bind | `core/backend/router/door.ts` |
| 2 shape, 3 floor | `core/backend/router/shape.ts` |
| 4 ceiling | `charge` in `core/backend/router/open-calls.ts` |
| 5 precheck, 6 route | `run` in `core/backend/router/route.ts` |
| 7 prepare, 8 decide, 9 guard, 10 perform | `provide` in `core/backend/router/provide.ts` |
| 11 record | `finish` in `core/backend/router/open-calls.ts` |

### TypeScript met on these paths

- `type X = { … }` names a shape, like a C struct with no storage of its own. It disappears at runtime and checks nothing then
- `A | B` with a `kind` field is a tagged union: code switches on `kind` as C switches on a tag
- `a?.b` reads `b` only when `a` isn't `null` or `undefined`. `a ?? b` gives `b` when `a` is `null` or `undefined`
- `async` functions return a Promise. `await` pauses that function until it settles while anything else may run meanwhile. A security check before an `await` may not hold after it
- `value as T` is a cast the compiler trusts and nothing checks. A `create…()` function that returns an object of closures plays the role of a class with private fields

## Flow 1: a plugin's call to a provider

**Starts:** a plugin's code calls a provider action through the SDK, for example `ctx.luoshu.read({ path })`. No plugin that ships with hetu reads a note this way, so any plugin holding a `luoshu.read` item stands in.
**Ends:** the router sends one reply down the plugin's own way, either `ok` with the result or a refusal with a fixed code. It hands one audit record to recording. luoshu holds a latch on the note from `prepare` until `perform` ends or the call is given up.

```mermaid
sequenceDiagram
    participant P as plugin worker (core/sdk)
    participant H as worker host relay
    participant D as router door
    participant FC as flood control
    participant S as shape and floor
    participant OC as open calls
    participant PR as provider steps (provide.ts)
    participant G as gate
    participant L as luoshu
    participant RC as recording

    P->>H: call luoshu.read as JSON text
    H->>H: message rate and byte budget
    alt past the flood cap or malformed
        H-->>P: worker cut off, plugin reads crashed
    end
    H->>D: text on main's port, parsed by asPort
    D->>FC: admit(way)
    alt drop
        FC-->>D: dropped unread, no reply
    else flood
        FC-->>D: way closed, plugin reads crashed
    end
    D->>S: shape (envelope and args schemas), floorOf
    S-->>D: power, luoshu.read on the raw path
    D->>FC: acquire(caller, root, bytes)
    alt no room
        FC-->>P: throttled
    end
    D->>OC: admitted (deadline, timer, abort signal)
    OC->>G: precheck, decide at stage raw
    alt refused, gate starting or gate down
        G-->>P: not-granted, switched-off, starting or policy-down
    end
    PR->>L: prepare(call)
    L->>L: canonical path, take the latch on its key
    L-->>PR: scope with the canonical path
    PR->>G: decide at stage canonical
    alt any refusal at the canonical stage
        PR->>L: release(call), latch freed
        alt item asks at first use
            G-->>P: needs-confirm with a request id
        else answer made on an older snapshot
            G-->>P: stale
        else refused
            G-->>P: not-granted or switched-off
        end
    end
    PR->>L: perform(call, prepared)
    L->>L: read or write, latch freed in finally
    L-->>PR: result
    PR->>OC: result, finish
    OC-->>P: reply ok
    OC->>RC: audit record
```

### Call path

1. `core/sdk/client.ts` `makeClient`: `ctx.luoshu.read` becomes `request('luoshu.read', args)`
2. `core/sdk/calls.ts` `Calls.request`: holds the call to `callsInFlight`, sets the SDK's deadline, then `send` builds `{ v, kind: 'call', id, action, args }`
3. `core/sdk/worker.ts` `post` in `pacedTransport`: JSON text, paced to 90% of the rate and byte budget
4. `core/frontend/workers/host.ts` `WorkerHost.fromWorker`: the relay in the hidden renderer has `admit` weigh the text, count it (`countMessage`) and cut the worker off on flood or malformed, else posts it to main
5. `core/backend/runtime/electron.ts` `asPort`'s message listener: refuses anything but text within the cap, parses JSON
6. `core/backend/router/door.ts` `register`'s `port.on('message')`: every message goes to `receive`
7. `core/backend/router/door.ts` `receive` calls `admit`: flood control's `admit` in `core/backend/flood-control/flood-control.ts`. `flood` closes a plugin's way, `drop` gives no reply
8. `core/api/envelope.ts` `kindOf`, which `core/backend/router/door.ts` calls, sends a `call` to `call` in `core/backend/router/route.ts`
9. `core/backend/router/route.ts` `shape` in `core/backend/router/shape.ts`: the strict envelope, args within `argumentBytes`, the action's schema, the parent if one is named
10. `core/backend/router/route.ts` `floorOf` in `core/backend/router/shape.ts`: a provider action with a capability is `power` with the raw paths as scope. `luoshu.list` has none and is `free`
11. `core/backend/router/route.ts` `charge` in `core/backend/router/open-calls.ts`: flood control's `acquire` in `core/backend/flood-control/flood-control.ts` charges calls and bytes in flight to the caller and the root of its chain. `null` is `throttled`
12. `core/backend/router/route.ts` `admitted` in `core/backend/router/open-calls.ts`: the deadline (`ownDeadline`), the abort controller (`ended`) and the timeout timer
13. `core/backend/router/route.ts` `run` precheck: `judgeAll` in `core/backend/router/provide.ts` with stage `raw`
14. `core/backend/router/provide.ts` `decideFor`: gate off by the human passes (`gateOpen`), a gate still starting is `starting`, gate down is `policy-down`, else `gate.decide`
15. `core/backend/policy/gate/gate.ts` `decide` and `judgeItems`: every path needs an item that covers it, an item switched off is `switched-off`, at the raw stage an item that asks passes
16. `core/backend/router/provide.ts` `decideFor`: only an exact `allow: true` on the current snapshot (`view`) lets the call on, an older `view` is `stale`
17. `core/backend/router/route.ts` `run` routes to `provide` in `core/backend/router/provide.ts`, which looks the provider up through `core/backend/modules/modules.ts` `provider` (`unavailable` while luoshu is off or failed)
18. `core/backend/router/provide.ts` `provider.prepare` in `core/backend/providers/luoshu/luoshu.ts`: canonicalises the path and takes the latch (`latch`, a promise queue per key)
19. `core/backend/router/provide.ts` `provide`: a call that ended while prepare waited gives the latch back through `release`
20. `core/backend/router/provide.ts` `judged`: decide at stage `canonical` on the frozen prepared scope. An `ask` raises the prompt and answers `needs-confirm`. A refusal releases the latch
21. `core/backend/router/provide.ts` `provide` calls `guard`: guards hook only the actions that change a note (`guardableActions` in `core/api/ids.ts`), so a read passes. A write, remove or move asks the lock module's guard (flow 2)
22. `core/backend/router/provide.ts` `provider.perform` in `core/backend/providers/luoshu/luoshu.ts`: acts on the path prepare resolved, with `call.judge` for a second look. It frees the latch in `finally`
23. `core/backend/router/provide.ts` `result` in `core/backend/router/open-calls.ts`: the result within `resultBytes`
24. `core/backend/router/open-calls.ts` `finish`: aborts the signal, gives flood control's room back, sends the reply and records through `core/backend/router/context.ts` `recordCall` to `core/backend/recording/recording.ts` `call`
25. The reply goes back the same way: `core/backend/runtime/electron.ts` `postMessage` as text, `core/frontend/workers/host.ts` `main.onmessage` to the worker, `core/sdk/plugin.ts` `receive`, `core/sdk/calls.ts` `reply`. `starting` and `throttled` are retried there within the deadline

### Where a change here usually goes wrong

- A new exit between `prepare` and `perform` in `core/backend/router/provide.ts` `provide` that doesn't call `release()` leaves the note's latch held. Every later call on that note then waits in `prepare` until its own deadline
- Anything awaited between the canonical judgement (`judged` in `core/backend/router/provide.ts`) and `perform` lets the grants snapshot move in between. Only the frozen `prepared` should reach `perform`, never the object `prepare` returned
- `decideFor` trusts only `allow === true` with `view` equal to the current snapshot (`decideFor` in `core/backend/router/provide.ts`). Reading the answer loosely, or dropping the view check, turns an old or malformed answer into a yes
- A new provider action needs its row in `providerTable` in `core/api/actions.ts`. A row with `capability: null` is `free` at the floor (`floorOf` in `core/backend/router/shape.ts`) and skips the gate
- Flood control's answers are read so a throw or an odd value drops or fails the message (`admit` in `core/backend/router/door.ts`, `charge` in `core/backend/router/open-calls.ts`). A refactor that defaults to `pass` fails open

## Flow 2: the editor saving a note

**Starts:** the human saves in the editor window, which calls `Notes.save` (`save` in `core/frontend/editor/notes.ts`).
**Ends:** the note is on disk under its new version, the window gets the version back, luoshu publishes `luoshu.changed` with the path and the bus delivers it to every subscriber the gate lets list that path. No history commit happens on this path.

```mermaid
sequenceDiagram
    participant E as editor page (notes.ts, link.ts)
    participant W as window way (window-way.ts)
    participant D as router door
    participant FC as flood control
    participant G as gate
    participant L as luoshu
    participant LK as lock module (guard)
    participant B as bus (bus.ts)
    participant SW as subscribing plugin
    participant RC as recording
    participant HI as history

    E->>W: IPC hetu:window, luoshu.write with baseVersion and onBehalf
    W->>W: checkSender, the window's own top frame on its hetu host
    alt any other sender
        W-->>E: dropped unread
    end
    W->>D: window(), caller window editor n
    D->>FC: admit(way)
    alt over the rate
        FC-->>D: never run, a call answered throttled, a window's way is never closed
    end
    D->>G: precheck on the editor's fixed items
    D->>L: prepare, latch on the note's key
    D->>G: decide at stage canonical
    D->>LK: guard, the note's path against the locks
    alt another holder locks the note
        LK-->>E: locked, the page keeps a draft
    end
    D->>L: perform, write under the latch
    alt version moved since the page read it
        L-->>E: stale, the page keeps a draft
    end
    L->>L: temp file, sync, rename over the note
    L->>B: publish luoshu.changed with the path
    L-->>D: new version
    D-->>E: reply ok, the version
    D->>RC: audit record naming onBehalf
    B->>G: canList(subscriber, path)
    alt gate down
        B->>B: held back, events.dropped once it is up
    else subscriber may not list the path
        B->>B: skipped
    end
    B->>SW: event luoshu.changed with the path
    SW->>B: ack seq
    Note over HI: nothing commits on a save
```

### Call path

1. `core/frontend/editor/notes.ts` `Notes.save`: `send` sends `luoshu.write` with the path, text and `baseVersion`. `onBehalf` names the plugins that edited the note through the drawer
2. `core/frontend/editor/link.ts` `CoreLink.call`: `{ v: 1, kind: 'call', id, action, args, onBehalf }`
3. `core/frontend/editor/preload.ts` `send`: `ipcRenderer.send('hetu:window', message)`, the page's only way to main
4. `core/backend/runtime/window-way.ts` the IPC listener in `WindowWay`: names the load `n` and hands the message to the router's `window` way
5. `core/backend/runtime/window-way.ts` `checkSender` answers true only for the window's own top frame, alive, on `hetu://editor` with no user or port. The wrapper turns that into the caller `{ kind: 'window', role, n }` or `null`
6. `core/backend/router/door.ts` `window`: runs the check before anything else, parses the caller as `{ kind: 'window', role, n }` and calls `receive`
7. `core/backend/router/door.ts` `receive`: flood control's `admit`. A window's call over the rate is answered `throttled` and never run, past the flood cap it gets no reply. Its way is never closed, since that would lock the human out
8. `core/backend/router/route.ts` `call`, then `shape` and `floorOf` (both in `core/backend/router/shape.ts`): `luoshu.write` is `power` on the raw path
9. `core/backend/router/open-calls.ts` `admitted`: a window's `onBehalf` makes no pair (`pairOf` in `core/backend/router/context.ts` needs a plugin root)
10. `core/backend/router/route.ts` `run` precheck through `core/backend/router/provide.ts` `decideFor` to `core/backend/policy/gate/gate.ts` `decide`. A window's items come from `itemsOf`, compiled from the fixed list `windowGrants` in `core/api/windows.ts` by `stateChanged`
11. `core/backend/router/provide.ts` `provide`: `prepare` in `core/backend/providers/luoshu/luoshu.ts` takes the latch
12. `core/backend/router/provide.ts` `judged`: decide at stage `canonical`, then `guard`: `luoshu.write` expects the lock guard (`guards` in `core/api/ids.ts`), which `guard` in `core/backend/modules/modules.ts` hands the router while the lock module is on. It checks the path against every other holder's locks (`check` in `core/backend/lock/lock.ts`). A note another holder locked answers `locked` and the latch is released. With the lock module failed the write answers `guard-down`. Switched off by the human, the step is skipped
13. `core/backend/providers/luoshu/luoshu.ts` `perform` calls `write`: the version check under the latch (`stale` when it moved), the temp file and `sync`, the look that the name still holds that version (`holdsVersion` in `core/backend/providers/luoshu/same-file.ts`), the rename over the note
14. `core/backend/providers/luoshu/luoshu.ts` `publish('changed', path)`: the closure from `core/backend/modules/modules.ts` `luoshuPublish` (only `changed` and `outside`, a throw never fails the write) to the `publish` option in `core/backend/wire.ts` `wireCore` and `core/backend/router/router.ts` `publishCore`
15. `core/backend/providers/luoshu/luoshu.ts` `unlatch` frees the latch in `finally`
16. `core/backend/router/open-calls.ts` `finish`: the reply with the new version, the audit record with `onBehalf`
17. `core/frontend/editor/notes.ts` `send` and `save`: the page keeps the version and drops the draft. On `stale` or `locked` it keeps the draft and tells the human
18. `core/backend/router/bus.ts` `publish`: for each live subscription of `luoshu.changed`, a path goes nowhere while the gate is down and only to subscribers whose `canList` answers true, through `core/backend/router/provide.ts` `listable` to `core/backend/policy/gate/gate.ts` `canList`
19. `core/backend/router/bus.ts` `deliver`: one credit per event, past the credits it drops and later sends one `events.dropped`
20. A plugin's side: a plugin subscribed to `luoshu.changed` (judged under `events.subscribe` by `eventsFloor` in `core/backend/router/shape.ts`), hears the event in `core/sdk/events.ts` `receive`, acks and reads the note again through flow 1
21. **Not on this path:** a commit. The editor window holds `history` with read access only (`windowGrants` in `core/api/windows.ts`) and no core part calls `history.commit`. A commit happens only when a plugin holding a `history` item with commit access calls it. It then runs the provider steps of flow 1 into `core/backend/providers/history/history.ts` `perform` and `commit`, naming the caller as committer through `signatureOf` in `core/api/policy-jobs.ts`

### Where a change here usually goes wrong

- The window's caller is only what `WindowWay` names after `checkSender` (`checkSender` in `core/backend/runtime/window-way.ts`, `window` in `core/backend/router/door.ts`). Any `await` before that check, or a caller read from the message, lets a frame or another page speak as the editor
- The window's grants are fixed in `windowGrants` in `core/api/windows.ts`. Adding an item there widens every editor load, with no Confirm and no record of the change
- The version check is under the latch (`versionAt` in `core/backend/providers/luoshu/luoshu.ts`). Moving the read of the version before `prepare`'s latch reopens a lost update between two writers
- Events carry paths. The bus hands a path only to subscribers `canList` allows (`publish` in `core/backend/router/bus.ts`). A new way to deliver events that skips it leaks note names to plugins that can't read them
- A window's `onBehalf` is attribution only (`pairOf` in `core/backend/router/context.ts`). Code that builds a pair from it would let a label grant

## Flow 3: a grant change and its Confirm

**Starts:** either a plugin's call meets an item whose first use asks, or the human asks for a change in the trusted window, such as `grant.widen`.
**Ends:** the human confirms in the trusted window, the `security.confirm` record lands, the plugins manager writes the state in a safe order, a new grants snapshot reaches the gate and the router judges every open call with power again, stopping the ones no longer covered with `stale`. A Cancel or a lapse ends it with nothing applied.

```mermaid
sequenceDiagram
    participant P as plugin (core/sdk)
    participant RT as router (provide.ts)
    participant G as gate
    participant PM as plugins manager
    participant RQ as requests (requests.ts)
    participant SV as security view
    participant TW as trusted window
    participant GC as grant risk classifier
    participant ST as state store
    participant M as core modules
    participant RC as recording

    alt a plugin's first use of an item
        P->>RT: call with power
        RT->>G: decide at stage canonical
        G-->>RT: ask with the item's key
        RT->>PM: asks.raise(ask, access)
        alt declined earlier this run
            PM-->>P: not-granted, declined
        end
        PM->>RQ: raise item.on
        alt another ask from the plugin open
            RQ-->>P: throttled
        end
        RQ-->>P: needs-confirm with the request id
    else the human asks for a change
        TW->>PM: security.request, grant.widen
        PM->>RQ: request(change, from)
        RQ->>SV: asked(change, effect)
        alt the change narrows
            RQ->>PM: applyNow at once, record after
            RQ-->>TW: applied
        else land, confirmOff on and no word to type
            RQ->>RC: security.confirm record lands first
            RQ->>PM: applyNow at once
            RQ-->>TW: applied
        else held
            RQ-->>TW: held with the request id
        end
    end
    TW->>RQ: security.confirm(requestId, draw) with its press
    alt press on another request or drawing, or that saw the request too short
        RQ-->>TW: throttled
    end
    RQ->>SV: confirms(change, typed)
    alt the word typed is wrong
        SV-->>TW: invalid
    else state files moved since the request
        RQ-->>TW: stale, request dropped
    end
    RQ->>RC: security.confirm record
    alt record lost
        RQ-->>TW: failed, nothing applied
    end
    RQ->>PM: applyNow(change, confirmed)
    PM->>GC: classes(table)
    GC-->>PM: verdicts, checked by checkedAnswer
    PM->>ST: entries whose class rises
    PM->>ST: the plugin's own entry
    PM->>ST: entries whose class falls
    PM->>M: bumped, snapshot number plus one
    M->>G: stateChanged(grants snapshot)
    PM->>RT: changed()
    RT->>G: judge every open call with power again
    alt no longer covered
        RT-->>P: stale, the abort signal fires
    end
```

### Call path

The plugin's ask:

1. `core/backend/policy/gate/gate.ts` `judgeItems`: at stage `canonical` an item on the `firstUse` list answers `{ ask: key, view }`
2. `core/backend/router/provide.ts` `decideFor` calls `raise`, which calls the plugins manager's `asks` handed in through `link.asks` in `core/backend/plugins-manager/plugins-manager.ts`
3. `core/backend/plugins-manager/identities.ts` `asks.raise`: only a plugin's own granted item that asks, `declined` after a Cancel this run, else `requests.raise` of `item.on` within `firstUseAsks`
4. `core/backend/plugins-manager/requests.ts` `raise` and `hold`: the same change finds the open request, past the plugin's places is `throttled`, else a request id with the state's fingerprint and a `security.request` record
5. `core/backend/router/provide.ts` `decideFor`: the call answers `needs-confirm` with the request id

The human's request:

6. `core/frontend/trusted/view.ts` `ask`: `security.request` with the change. The floor admits it from any window (`security.request` in `core/api/actions.ts`)
7. `core/backend/plugins-manager/plugins-manager.ts` `serve` to `core/backend/plugins-manager/changes.ts` `request`, parsed by the change schema
8. `core/backend/plugins-manager/requests.ts` `request` asks `asked`, which asks `core/backend/security-view/security-view.ts` `asked` with one of three answers. `apply`: a narrowing applies at once with its record after. `land`: from the trusted window with a press behind the call, `confirmOff` on and no word to type, the `security.confirm` record lands and the change applies at once through `landThenApply`. `hold`: anything else waits for the Confirm

The Confirm:

9. `core/frontend/trusted/window.tsx` `Drawn` tells main what is drawn through `core/frontend/trusted/drawn.ts` `place`: `app.drawn` at once as not painted and two frames later as painted. `core/backend/runtime/seen-count.ts` `SeenCount` counts `INPUT_DELAY_MS` and `FIRST_IN_LINE_MS` from there and answers what is left, and sends `core.showing` (`showing` in `core/backend/router/router.ts`) whenever it counts anew. Confirm goes live only once nothing is left. Then `core/frontend/trusted/view.ts` `confirm`: `security.confirm` with the request id, the number of the drawing it stood in and any typed word
10. `core/backend/router/shape.ts` `floorOf`: `from: 'trusted'` only. The Confirm takes the newest press whose release main heard in the window in the last second, however long ago it was made (`takePress` in `core/backend/runtime/trusted.ts`) and answers `throttled` with none, as it does once a quit started. A press is what `SeenCount` had counted as main heard it go down (`press` in `core/backend/runtime/seen-count.ts`), so one made on a grey Confirm while main is stuck can count once main wakes, for the same request and drawing and up to 50 ms early for each stall. None heard inside `INPUT_DELAY_MS` of `core/api/trusted.ts` counts, and one goes when the window shows anew, draws something else or another request comes first. A request or a folder pick needs one too while it can apply with no Confirm (`appliesUnasked` in `core/backend/plugins-manager/changes.ts`). One let on with none, since it would have waited, still waits if changes come to apply with no Confirm meanwhile (`request` in `core/backend/plugins-manager/requests.ts`). Every other call goes on. The press goes on with the call (`ServedCall` in `core/backend/router/header.ts`)
11. `core/backend/plugins-manager/plugins-manager.ts` (the `security.confirm` case) to `core/backend/plugins-manager/changes.ts` `confirm` to `core/backend/plugins-manager/requests.ts` `confirm`, inside `exclusive`, one change at a time. It refuses `throttled` unless the call's own press had this request in view, in the drawing the Confirm names and for `FIRST_IN_LINE_MS` of `core/api/trusted.ts` as main heard it go down, however long the call waited since and whether the security view is on or off
12. `core/backend/plugins-manager/requests.ts` `confirmed` asks `core/backend/security-view/security-view.ts` `confirms`: the word typed for a security control's off. With the view off no word is asked and that change is refused `not-granted`
13. `core/backend/plugins-manager/requests.ts` `confirm`: the fingerprint read again, a moved state is `stale`
14. `core/backend/plugins-manager/requests.ts` `landThenApply`: the `security.confirm` record must land, a lost record applies nothing, then `applyNow`. Whether hetu stopped since the change was let on is asked before the record and again before `applyNow` (`stillLet`), for a change with no Confirm too. A change refused `unavailable` because the start has not scanned the plugin folder yet stays held, so its Confirm can come again
15. `core/backend/plugins-manager/changes.ts` `applyNow`, which refuses a `plugin.` change `unavailable` until the start scanned the plugin folder: `item.on` goes to `switchItem` (no classing, the entry's item leaves `firstUse`), `grant.widen` and `grant.narrow` to `grant`
16. `core/backend/plugins-manager/changes.ts` `classes` in `core/backend/plugins-manager/classes.ts`: `askClasses` calls the classifier (`core/backend/policy/grant-risk-classifier/decide.ts` `classes`) and checks the answer with `checkedAnswer` in `core/api/classes.ts`. Down, or an answer the check refuses, counts as the highest class with every item asking
17. `core/backend/plugins-manager/classes.ts` `decided`: each entry's class and asks with whether it `rises`, read from the stored class numbers
18. `core/backend/plugins-manager/changes.ts` `grant` calls `writeClassed` in `core/backend/plugins-manager/classes.ts`: `settle(others, true)` writes entries that rise first, then the plugin's own entry through `core/backend/boot/state.ts` `writePlugin`, then `settle(others, false)` for the ones that fall
19. `core/backend/plugins-manager/classes.ts` `raiseOwed` raises each notice owed, then `grant` calls `bump`
20. `core/backend/plugins-manager/base.ts` `bump`: `n` plus one, `modules.bumped` in `core/backend/modules/modules.ts` pushes to the gate, which reads `grantsSnapshot` in `core/backend/plugins-manager/changes.ts` into `stateChanged` in `core/backend/policy/gate/gate.ts`
21. `core/backend/plugins-manager/lifecycle.ts` `refresh` calls `link.changed()`, which is `core/backend/router/router.ts` `changed`: `bus.sync` asks again about subscriptions, then `rejudge`
22. `core/backend/router/provide.ts` `rejudge`: every open call the gate let on is judged again on its frozen scope, no prompt raised. A refusal calls `revoke` with `stale`, or `policy-down` when the gate can't judge
23. `core/backend/router/open-calls.ts` `revoke`: a call not yet in perform stops at once with the code. One in perform gets its signal aborted and answers the code if its perform throws (`provide` in `core/backend/router/provide.ts`)

### Where a change here usually goes wrong

- The write order: entries that rise before the change's own write, entries that fall after (`withClassChange` and `settle` in `core/backend/plugins-manager/classes.ts`). A failed write then leaves a class too high, never too low. Reordering them, or awaiting the falling writes as the rising ones are, breaks that
- Record before apply: `landThenApply` applies nothing when the `security.confirm` record is lost (`landThenApply` in `core/backend/plugins-manager/requests.ts`). The one exception is switching recording off (`stopping`), which applies even with its record lost, since the log it switches off is what can't write. A shortcut that applies first loses the trail for exactly the widening changes
- A change waits after it was let on: in the change queue, on its record, on a folder read and on its plugin's stop. hetu may stop meanwhile, so `stillLet` in `core/backend/plugins-manager/requests.ts` asks again with nothing awaited before what it guards. An await put between the two, or in a change's own apply before its first write with no check after it (`installNow`, `applyStaged` and `stoppedWhile` in `core/backend/plugins-manager/changes.ts` have one), lets the change apply in the stopped mode
- The fingerprint must cover every file the change reads (`fingerprint` in `core/backend/plugins-manager/base.ts`, `fingerprint` in `core/backend/boot/state.ts`). A new change kind that reads another file needs it there, or a Confirm applies over an edit made after the request
- Every applied change that moves grants must end in `bump` in `core/backend/plugins-manager/base.ts`. A path that writes an entry without it leaves the gate on the old snapshot and open calls never judged again
- `rejudge` uses the frozen scope the gate let on and raises no prompt (`rejudge` in `core/backend/router/provide.ts`). Passing a live object or allowing a prompt there opens an ask loop on every grant change

## Flow 4: boot to ready

**Starts:** Electron loads `core/backend/main.ts`. `beforeReady` runs synchronously. The top-level code then runs the stdio shim when hetu was started as one, else calls `void start()` when `beforeReady` returned something other than `null`.
**Ends:** either the editor window opens once the core modules are up and the fail-safe checks passed, while the update check starts and the door and the plugin folder's plugins still start behind it, and `core.ready` is recorded with every policy job's state once every plugin settled, after which the startup flow runs, or hetu is in the stopped mode with only the trusted window, or the native box when the security view is off. The stopped mode after a fail-safe control (the gate, flood control or the lock) failed at start, or left a start marker that shows its start hung main the run before, offers three answers: Try again, Start with it switched off and Quit.

```mermaid
sequenceDiagram
    participant MAIN as main.ts
    participant BOOT as boot.ts
    participant ST as state store (state.ts)
    participant WIRE as wire.ts
    participant PM as plugins manager
    participant M as core modules
    participant G as gate
    participant FC as flood control
    participant RT as runtime (start-windows.ts, quit.ts, windows)
    participant TW as trusted window

    MAIN->>BOOT: boot()
    BOOT->>BOOT: data folder lock, event log opened
    BOOT->>ST: load(), hash line, format 3 only
    BOOT->>ST: default switches when the file is missing
    BOOT-->>MAIN: Booted
    MAIN->>WIRE: wireCore
    WIRE->>WIRE: modules, recording, router, plugins manager
    MAIN->>RT: startWindows
    RT->>PM: start(), then waits for pastCore
    PM->>PM: readDoor, door.js read once
    PM->>PM: start markers the run before left
    alt a control's start hung main the run before
        PM->>RT: stopped mode, naming that control
    end
    PM->>M: start(off, handed)
    M->>G: start marker written, begin, push stateChanged(grants snapshot), marker cleared
    M->>FC: start marker written, begin with no start of its own, marker cleared
    M->>M: the lock marked the same and handed the notes folder
    alt a fail-safe control failed
        M->>M: every other module left never begun
        PM->>PM: enterStopped
        PM-->>RT: pastCore ended
        RT->>MAIN: onStopped
        MAIN->>RT: afterFailure
        alt security view off
            RT->>RT: native box, Quit or Try again
        else
            RT->>TW: Try again, Start with it switched off, Quit
        end
    else
        M->>M: classifier, storage, luoshu, history, exec, heartbeat, recording, security view
        PM-->>RT: pastCore up
        RT->>MAIN: openEditor
        MAIN->>RT: editor window with its window way
        RT->>MAIN: coreUp, the update check
        PM->>PM: replan, pump, mint each half's port, the door first in its utility process
        PM->>PM: classAll, scan, replan, settled
        PM->>PM: core.ready
        RT->>MAIN: ready, the startup flow
    end
```

### Call path

1. `core/backend/main.ts` `beforeReady` (`core/backend/runtime/before-ready.ts`), then `runShim` in `core/backend/runtime/shim.ts` for the stdio shim (flow 5) or `void start()` when it returned something other than `null`, which runs `start`
2. `core/backend/main.ts` calls `installDirFor` in `core/backend/runtime/before-ready.ts`: the install folder and the folder of the code built beside `main.js`, inside `app.asar` in a packaged build. The plugins manager gets `door.js` in that folder as `doorFile` (`doorFile` in `core/backend/main.ts`)
3. `core/backend/main.ts` `boot` in `core/backend/boot/boot.ts`: the data folder, the lock (one hetu per data folder), then the call to `checked` inside the `try` after the lock
4. `core/backend/boot/boot.ts` `log.open()`: the event log. A log that can't open leaves notes usable and `log.healthy` false
5. `core/backend/boot/boot.ts` `store.load()` in `core/backend/boot/state.ts`: each file alone through `readChecked`, the hash line checked before parsing, a later format read as `newer` and never written over, an earlier one as `invalid`
6. `core/backend/boot/boot.ts` `checked`: a missing switches file is `gone` and suspect when hetu ran here before
7. `core/backend/boot/boot.ts` `checked`: default switches written before anything is logged
8. `core/backend/boot/boot.ts` `checked`: `boot.check`, `boot.suspect` and `boot.default-written` records, unless recording is switched off
9. `core/backend/main.ts` `app.whenReady`, sessions locked down
10. `core/backend/main.ts` `wireCore` in `core/backend/wire.ts`: `buildModules`, `createRecording`, `createGateActions`, `new Router`, the served parts, `new PluginsManager`, `router.read`
11. `core/backend/main.ts` `freezeIntrinsics`: the built-ins main decides with are frozen before any module starts
12. `core/backend/main.ts` `startWindows` (`startWindows` in `core/backend/runtime/start-windows.ts`) calls `pluginsManager.start` in `core/backend/plugins-manager/plugins-manager.ts`, which runs `starting` and, however it ends, settles `pastCore` as `ended` if it had not said `up`, then waits for `pastCore` (`startWindows`)
13. `core/backend/plugins-manager/plugins-manager.ts` `readDoor` (in `core/backend/plugins-manager/inventory.ts`): `door.js` read once, its record built in code by `doorRead` in `core/backend/plugins-manager/verify.ts` with no manifest read and no hash to check it against. Code that can't be read leaves the door refused `missing` and the start goes on without it
14. `core/backend/plugins-manager/plugins-manager.ts` `start`: the fail-safe controls are the judging modules and every expected guard (`failSafeControls` in `core/api/ids.ts`), today the gate, flood control and the lock. A start marker the run before left (`readStartMarkers` in `core/backend/plugins-manager/folders.ts`) names a control whose start hung main and enters the stopped mode before any module begins. One of a control the human switched off is cleared instead. An expected guard no core module holds that reads neither on nor off stops hetu too. The lock guard expected on every write, remove and move (`guards` in `core/api/ids.ts`) is a core module's, so it starts with the modules
15. `core/backend/plugins-manager/plugins-manager.ts` `modules.start` in `core/backend/modules/modules.ts`: the fail-safe controls first and alone, in the order of `coreModuleIds` in `core/api/ids.ts`: `gate`, `flood-control`, `lock`
16. `core/backend/modules/modules.ts` `marked`: for each fail-safe control that is on, one at a time, its start marker written and synced (`writeStartMarker` in `core/backend/plugins-manager/folders.ts`), `begin` within `readyMs`, `push` and the marker cleared once that push returned. A start that hangs main leaves its marker for the next launch. The gate's push is `stateChanged(grants())` and the lock's hands it the notes folder. A throw or a start past `readyMs` marks it failed. Flood control has no start and no push
17. `core/backend/modules/modules.ts` `start`: a fail-safe control failed leaves every other module never begun, except recording and the security view, which last with flood control and the lock (`lasting`)
18. `core/backend/modules/modules.ts` `bring(rest)`: `run` opens storage, starts history (finds git) and exec, opens the heartbeat (`open` in `core/backend/heartbeat/heartbeat.ts`). Push hands luoshu and history the notes folder
19. `core/backend/plugins-manager/plugins-manager.ts` `start`: a fail-safe control that failed calls `enterStopped` in `core/backend/plugins-manager/lifecycle.ts`, which stops every plugin and closes the modules, gate last
20. `core/backend/runtime/start-windows.ts` `startWindows`: a start that ended in the stopped mode before the core was up tells main through `onStopped` (the `startWindows` call in `core/backend/main.ts` `start`), which goes to `afterFailure` in `core/backend/runtime/quit.ts` by `onFailure` (`onFailure` in `core/backend/main.ts` `start`). With the security view off, the native box (buttons from `stoppedBox`) offers Quit or Try again. Otherwise only the trusted window opens
21. The three answers in the trusted window: `stoppedScreen` in `core/frontend/trusted/view.ts` offers `retry`, `switch-off` and `quit`, drawn by `Stopped` in `core/frontend/trusted/requests.tsx`
    - Try again: `relaunch` in `core/frontend/trusted/view.ts`, served by `core/backend/main.ts` `start` (`app.relaunch`). The quit that follows clears every start marker (`leave` in `core/backend/runtime/quit.ts`, `triedAgain` in `core/backend/plugins-manager/lifecycle.ts`). As in every quit, records a failed log still refuses get one more look at its file, so they land when the folder was mended (`flush` in `core/backend/recording/recording.ts`)
    - Start with it switched off: `choiceChange` in `core/frontend/trusted/view.ts` asks for `plugin.off` of the control, which needs its id typed (flow 3), then `applyNow` in `core/backend/plugins-manager/changes.ts` clears the restart marker with the control's start marker and the page calls `app.relaunch`
    - Quit: `quit` in `core/frontend/trusted/view.ts`, served by `core/backend/main.ts` `start` (`app.quit`). A clean Quit keeps a start marker, so the next launch stops in the fail-safe again
22. `core/backend/plugins-manager/plugins-manager.ts` `start`: otherwise `pastCore` says `up`, and `startWindows` opens the editor (`startWindows` in `core/backend/runtime/start-windows.ts`) unless a quit began or an editor is open already: `openEditor` in `core/backend/main.ts` `start` runs `editorWindow` and binds its `WindowWay`. Then `coreUp` runs unless a quit began: the updater's `ready`, which starts the first check. No plugin has started yet, so a plugin that never says ready holds only itself. A second start before this opens nothing (the second-instance handler in `core/backend/main.ts` `start`)
23. `core/backend/plugins-manager/plugins-manager.ts` `start`: `phase` becomes `all`, then `replan`, `pump`, `launch` and `mint` (all in `core/backend/plugins-manager/lifecycle.ts`), which makes each half's port, registers it with the router in the same step and sends `init`. The door ranks before every plugin (`rank` in `core/backend/plugins-manager/base.ts`) and its port is registered as the utility process the core started, a worker's as a plain port (both in `mint`)
24. `core/backend/plugins-manager/plugins-manager.ts` `start`: `classAll`, `scan` of the plugin folder (`scan` in `core/backend/plugins-manager/inventory.ts`), then `scanned` is set, `replan`, `settled`. Until `scanned`, a `plugin.` change and an install answer `unavailable` (`applyNow` and `installNow` in `core/backend/plugins-manager/changes.ts`, `installs` in `core/backend/plugins-manager/plugins-manager.ts`), since the scan would replace what they wrote
25. `core/backend/plugins-manager/plugins-manager.ts` `start`: the `core.ready` record with every policy job's state
26. `core/backend/runtime/start-windows.ts` `startWindows`: once the start ended with no quit and no stop, an editor not yet open opens now and `coreUp` runs (only a start that ended before the core was up gets here without them), then `ready` (`ready` in the `startWindows` call in `core/backend/main.ts` `start`): while no plugin is installed, the startup flow in the trusted window over the editor

### Where a change here usually goes wrong

- The fail-safe controls start first and alone, each marked on disk across its start (`start` and `marked` in `core/backend/modules/modules.ts`). A module that judges yes or no but is left out of `judgingModuleIds` in `core/api/ids.ts` can fail or hang at start with hetu running on without it
- State files are checked by their hash line before any parse (`readChecked` in `core/backend/boot/state.ts`) and a newer format is never written over. A format change moves `FORMAT` and needs a reader for the format before, or every file on disk reads as `invalid`
- Defaults are written before anything is logged (`checked` in `core/backend/boot/boot.ts`). Logging first lets a crash in between make the next boot read a new install as a wipe
- `freezeIntrinsics` runs before `startWindows` starts the plugins manager (`start` in `core/backend/main.ts`). Any module code that runs earlier, at import or in `wireCore`, sees unfrozen built-ins
- The editor opens as soon as `pastCore` says `up` (`start` in `core/backend/plugins-manager/plugins-manager.ts`), before the door and the plugin folder's plugins start. A step put in the start before that point delays the window, and anything the start does after it runs with the editor open: a change that reads the plugin folder must wait for `scanned` as `applyNow` and `installNow` do (both in `core/backend/plugins-manager/changes.ts`), or the scan replaces what it wrote
- An expected guard nobody holds stops every start (`start` in `core/backend/plugins-manager/plugins-manager.ts`). Adding one to `guards` in `core/api/ids.ts` before its module exists locks hetu in the stopped mode

## Flow 5: an MCP client's call under a pair

**Starts:** an MCP client sends `POST /mcp` to `127.0.0.1:4747`, or a program on this computer that speaks MCP over stdio starts `hetu --mcp-stdio`, the shim, which relays its lines to the local pipe beside the door. Both are served by the door, core code in `core/backend/door` built into `door.js` beside `main.js`, which the plugins manager starts in a utility process of its own as `mcp-http-handler`.
**Ends:** the door answers with the status MCP gave or a fixed refusal, the pipe with MCP's line or a JSON-RPC error. Under the call, each sub-call the plugin holding `door.handle` makes is judged for the pair (the root's id, the door's `mcp-http-handler`, plus the grant key of the client's label, the client id before its `#`) beside its own items. `core.identityAsk` asks the human when the pair holds nothing. A history commit names the label as author and the root as committer.

**Today:** the MCP plugin, the one meant to hold `door.handle`, is **not built** and nothing ships one. `ctx.has('door.handle')` is false, so neither the door nor the pipe ever opens (`openDoor` in `core/backend/door/keeper.ts`) and the shim gives up on stderr after 30 s (`runShim` in `core/backend/runtime/shim.ts`). Once open, the door's token seam refuses every token (`refuseEveryToken` in `core/backend/door/checks.ts`), so only a client the human confirms on the pipe would reach `door.handle`. The router's pair handling, `core.identityAsk`, the connect and history's attribution are built and run for any plugin chain that carries an `onBehalf`.

```mermaid
sequenceDiagram
    participant C as MCP client
    participant PI as shim and pipe (shim.ts, pipe.ts, clients.ts)
    participant DR as door (server.ts, checks.ts)
    participant MS as mcpServe (mcp.ts)
    participant HH as door's host half (keeper.ts, core/sdk)
    participant RT as router
    participant G as gate
    participant MCP as door.handle holder, the MCP plugin (not built)
    participant PM as plugins manager
    participant TW as trusted window
    participant HI as history

    Note over DR: today the door and the pipe are closed, no plugin holds door.handle
    alt over HTTP
        C->>DR: POST /mcp
        DR->>DR: Host, Origin, Sec-Fetch-Site, route, rate, size
        alt a check fails
            DR-->>C: 400, 403, 404, 405, 413, 417, 429 or 505, counted by reason
        end
        DR->>DR: token(Authorization)
        alt no client named (every request once the door opens)
            DR-->>C: 401
        end
        DR->>MS: serve(client, body, headers, signal)
    else over stdio through the shim
        C->>PI: hetu --mcp-stdio, lines relayed to the local pipe
        PI->>PM: core.consentAsk for the client the first line names
        TW->>PM: Confirm, once a run for each client
        PM-->>PI: yes through core.consentAnswer, the connection gets its label
        PI->>MS: serve(label, line, signal) for each line
    end
    MS->>MS: labelOk, mcp- headers, calls per client
    MS->>HH: ctx.call door.handle with onBehalf set to the label
    HH->>RT: call envelope carrying onBehalf, on the utility port
    RT->>RT: floor admits door.handle from the utility port, the root call, no pair, no gate step
    alt no plugin holds door.handle
        RT-->>HH: unavailable, the door answers 503
    end
    RT->>MCP: deliver to the one holder with onBehalf and root
    MCP->>RT: sub-call with parent, pair formed
    RT->>G: decide on the caller's items and the pair's
    alt pair revoked
        G-->>MCP: not-granted
    else pair holds nothing
        G-->>MCP: not-granted
        MCP->>RT: core.identityAsk under the parent
        RT->>PM: identityAsk for the chain's pair
        PM-->>MCP: asked waiting
        TW->>PM: Confirm, identityGrant, bump
    end
    MCP->>RT: history.commit under the parent
    RT->>HI: perform, committer the root, author the label
    alt pair revoked while a call is open
        RT-->>MCP: stale
    end
```

### Call path

1. `core/backend/door/host.ts`: the host entry, `httpPlugin` with port 4747, `refuseEveryToken` and the local pipe's name (`core/api/pipe.ts` `pipeName`), built into `door.js` by `buildHost` in `core/build/main.ts`. The plugins manager reads it once at start (flow 4) and runs it in a utility process of its own, its port registered as that process's (`mint` in `core/backend/plugins-manager/lifecycle.ts`)
2. `core/backend/door/keeper.ts`: the door and the pipe open only while `ctx.has('door.handle')` (`openDoor`, `openPipe`). `has` reads the deps the plugins manager sends (`core/backend/plugins-manager/lifecycle.ts` `depsOf`), which name each role marked `from: 'door'` by its action, as its holder is. No plugin holds `door.handle`, so it reads `unavailable`
3. `core/backend/door/server.ts` `handle`: `checkDoor` in `core/backend/door/checks.ts` (Host, Origin, Sec-Fetch-Site, route), the rate, the declared size
4. `core/backend/door/server.ts` `handle`, the token seam: `refuseEveryToken` in `core/backend/door/checks.ts` answers `null`, so once the door is open every request ends in 401 here
5. `core/backend/door/server.ts` `options.serve` with the client the token named, never a value the request sent. The pipe reaches the same serving part with no token:
    - `core/backend/runtime/shim.ts` `runShim`: `hetu --mcp-stdio` reaches the pipe (`reachPipe`, starting hetu once when nothing answers) and relays stdin and stdout line by line (`relay`)
    - `core/backend/door/pipe.ts` `first`: the first line's `clientInfo` names the client (`clientOf`) and `join` in `core/backend/door/clients.ts` gives the connection a label of its own, the client id, `#` and a number. A client not confirmed in this run is asked for through `core.consentAsk` with that label as its field (`core/backend/door/clients.ts`, `ask` in `core/backend/plugins-manager/connects.ts`) and the answer polled through `core.consentAnswer` until the human confirms or cancels in the trusted window
    - `core/backend/door/pipe.ts` `openPipe`: each later line goes to the same serving part on behalf of the connection's label, under the door's rate. A refusal past the rate and every fixed answer go back as a JSON-RPC error on the line's id
    - `core/backend/door/clients.ts` `poll`: every 3 s `core.identities` is asked about each client with a connection open. A revoked client's connections close
6. `core/backend/door/mcp.ts` `mcpServe`: `labelOk` in `core/backend/door/checks.ts`, the `mcp-` headers, calls per client and in all
7. `core/backend/door/mcp.ts` `mcpServe` and `core/backend/door/keeper.ts`: `ctx.call('door', 'handle', args, { onBehalf, signal })`, never a plugin by name
8. `core/sdk/calls.ts` `send`: `onBehalf` goes on the envelope. The utility half posts through `core/sdk/utility.ts` `utilityTransport`. Main reads its port through `core/backend/runtime/electron.ts` `asPort` with the byte budget
9. `core/backend/router/door.ts` `receive`: anything heard from a utility half counts as alive for the heartbeat
10. `core/backend/router/shape.ts` `shape`: a root call keeps the `onBehalf` it sent, held to `label` in `core/api/envelope.ts`
11. `core/backend/router/shape.ts` `floorOf`: `door.handle` is a role (in `core/api/actions.ts`) marked `from: 'door'`, which `admits` takes only on a way the plugins manager registered as the utility process it started (`isDoor`), never by the caller's id or place. A role that names a label is refused without one. The floor decides the call and no gate step judges it. The door holds no grant
12. `core/backend/router/open-calls.ts` `admitted`: the root call has no parent, so no pair
13. `core/backend/router/route.ts` `run` routes a role to `role`: `holderOf` in `core/backend/plugins-manager/base.ts` names the one plugin whose grants hold the `door.handle` item, switched on, neither refused nor off. **Not built** past here: no plugin holds it, so the call answers `unavailable` (`role` in `core/backend/router/route.ts`), which the door turns into 503 (`STATUS_OF` in `core/backend/door/mcp.ts`) and the pipe into a JSON-RPC error (`refusedWords` in `core/backend/door/pipe.ts`)
14. With a holder ready, `handOn` sends the call, `onBehalf` and `root` down to it (`handOn` in `core/backend/router/route.ts`) and the SDK's `core/sdk/serving.ts` `deliver` gives the handler a client whose calls carry `parent`
15. `core/backend/router/shape.ts` `shape`: a sub-call takes its parent's `onBehalf` and may not set its own
16. `core/backend/router/open-calls.ts` `admitted`: under a parent, `pair = pairOf(root.caller, onBehalf)` (`pairOf` in `core/backend/router/context.ts`), the root's id, the door's `mcp-http-handler`, and the label's grant key, the client id before its `#` (`core/api/envelope.ts` `grantKeyOf`), so every session of one client shares one pair
17. `core/backend/router/provide.ts` `decideFor`: the `Access` carries the pair. `core/backend/policy/gate/gate.ts` `decide` judges the caller's items and the pair's items (`pairItems`, nothing for a revoked pair). A pair refusal is always `not-granted`. Once the pair allows, the caller's own decision is returned, so an ask is only ever for the caller's own item, as the comment says
18. `core/api/actions.ts` `core.identityAsk` has `from: 'pair'`. `core/backend/router/shape.ts` `admits` takes it only through `rootCalled`: the parent was delivered to this caller, has no parent of its own and carries a pair
19. `core/backend/plugins-manager/plugins-manager.ts` (the `core.identityAsk` case) to `core/backend/plugins-manager/identities.ts` `identityAsk`: the pair from the call, never an argument, `not-granted` once revoked, `throttled` during the pause after a Cancel, `granted` when it holds every item, else a request raised under the root's own places and `{ asked: 'waiting' }`
20. The human's Confirm runs flow 3 into `core/backend/plugins-manager/changes.ts` `applyNow` and `identityGrant` in `core/backend/plugins-manager/identities.ts`, which adds the items for this run only and calls `bump`. The snapshot carries them from `pairsSnapshot` and the gate compiles them in `stateChanged` in `core/backend/policy/gate/gate.ts`
21. `core/backend/providers/history/history.ts` `commit` reads the names from `signatureOf` in `core/api/policy-jobs.ts`: with a plugin root and an `onBehalf`, the committer is the root, the door's `mcp-http-handler`, and the author is the label
22. A revoke: `identityRevoke` in `core/backend/plugins-manager/identities.ts` marks the pair revoked for the run and calls `bump`, so `rejudge` in `core/backend/router/provide.ts` stops the pair's open calls as `stale`. On the pipe the next poll closes the client's connections (step 5)

### Where a change here usually goes wrong

- At the door the label comes only from the token seam (`handle` in `core/backend/door/server.ts`, `mcpServe` in `core/backend/door/mcp.ts`). On the pipe only the first line names a client and every later line carries the label `join` gave the connection (`openPipe` in `core/backend/door/pipe.ts`). A change that reads a client id from any later body or a header lets any client speak as another
- `shape` refuses a sub-call that sets its own `onBehalf` (`shape` in `core/backend/router/shape.ts`). Loosening it lets a callee move its chain onto another pair
- The floor admits `from: 'door'` only on the way the plugins manager registered as the utility process it started (`isDoor` in `core/backend/router/shape.ts`, `mint` in `core/backend/plugins-manager/lifecycle.ts`). Code that reads the caller's id or place there instead admits any way that carries them to `door.handle` and the `core.*` actions marked from `door`, not only the process the core started
- The pair exists only under a parent (`admitted` in `core/backend/router/open-calls.ts`). Code that drops it would let the holder's own items act for every client
- `rootCalled` admits `core.identityAsk` only from the call the root made directly (`rootCalled` in `core/backend/router/shape.ts`). Relaxing the `parent.parent === null` test lets any depth of the chain raise asks
- A revoke works through two places: `pairItems` answering nothing (`pairItems` in `core/backend/policy/gate/gate.ts`) and the `bump` that triggers `rejudge` (`identityRevoke` in `core/backend/plugins-manager/identities.ts`). Missing either leaves the pair live for new calls or for open ones
