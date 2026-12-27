import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { grantSentence } from '../api/trusted.ts'
import type { Armed } from '../frontend/trusted/arming.ts'
import { plansOf } from '../frontend/trusted/confirm-lines.ts'
import { UNHEARD } from '../frontend/trusted/drawn.ts'
import type { InstallBox } from '../frontend/trusted/install.ts'
import { Answer, Failed, holdingOf, Waiting } from '../frontend/trusted/requests.tsx'
import { requestKey, type Said, screen, type Screen, TrustedPage } from '../frontend/trusted/view.ts'
import { drawnOf, Failsafe, pressedBack } from '../frontend/trusted/window.tsx'

// What the trusted window draws of what waits for the human, drawn to markup with no DOM. Focus, the swap of a request
// and what a press does are end to end

const page = new TrustedPage({ send: () => {}, listen: () => {} })
const empty = screen({
  plugins: [], switches: { devMode: [], execAnyCommand: [], skipVerification: false, allowUnsigned: [], confirmOff: false },
  limits: { all: {}, plugins: {} }, luoshu: null, requests: [], identities: [], stopped: null, scanned: true, startupDue: false,
})
const request = (over: Partial<NonNullable<Screen['request']>> = {}): NonNullable<Screen['request']> => ({
  id: 'r1', kind: 'plugin.off', plugin: 'gate', text: 'Switch gate off', notes: ['n'], type: null, root: null, field: null,
  heading: [{ text: 'Switch gate off', label: false }], revoke: null, asker: 'Not asked in this window. hetu doesn’t say who asked', ...over,
})
const found = (over: object = {}): InstallBox => ({
  step: 'found', staged: 's1', source: 'From the zip "p.zip"', unsigned: 'unsigned', leftOut: null, count: '1 of 1 ticked', ready: true, busy: false,
  plugins: [{ id: 'p', label: 'p, version 1', line: 'Class 1 · replaces version 1.0.0', high: false, lines: ['why'], grants: [{ sentence: 'It asks for nothing', commands: [] }], problem: null, picked: true }], ...over,
} as InstallBox)

// A request named by its id alone stands for the one drawn, unchanged since it was armed
const past: Armed = { focus: false, request: 'r1', staging: 's1', confirms: true, main: { input: true, confirm: true, says: null } }
const armedOf = (armed: Armed, drawn: Screen['request'] | undefined): Armed =>
  (armed.request !== null && armed.request === drawn?.id ? { ...armed, request: requestKey(drawn) } : armed)
const draw = (over: Partial<Screen>, armed: Armed = past, note: string | null = null, refused = false) =>
  renderToStaticMarkup(<Waiting shown={{ screen: { ...empty, ...over }, note, refused, asked: null }} armed={armedOf(armed, over.request)} page={page} />)

// Each control as its tag and name with how it is marked
const controls = (markup: string) => [...markup.matchAll(/<(button|input)([^>]*)>([^<]*)/g)].map(([, tag, marks, name]) =>
  [tag === 'button' ? name : tag, ...(/ disabled=""/.test(marks!) ? ['disabled'] : []), ...(/ aria-disabled="true"/.test(marks!) ? ['grey'] : [])].join(' '))
const holding = (over: Partial<Screen>, armed: Armed) => holdingOf({ screen: { ...empty, ...over }, note: null, refused: false, asked: null }, armedOf(armed, over.request))

describe('a request waiting for its Confirm', () => {
  it('draws its Confirm disabled and the rest of its controls grey until its own delay passed, another one’s not counting', () => {
    const typed = { request: request({ type: 'gate', revoke: { kind: 'identity.revoke', root: 'a', field: 'b' } }) }
    const grey = ['input grey', 'Cancel grey', 'Confirm disabled grey', 'Cancel and revoke grey']
    expect(controls(draw(typed, { ...past, request: null }))).toEqual(grey)
    expect(controls(draw(typed, { ...past, request: 'r0' }))).toEqual(grey)
    expect(controls(draw({ request: request() }, { ...past, request: null }))).toEqual(['Cancel grey', 'Confirm disabled'])
    expect(controls(draw({ request: request() }))).toEqual(['Cancel', 'Confirm'])
    expect(controls(draw(typed))).toEqual(['input', 'Cancel', 'Confirm grey', 'Cancel and revoke'])
  })

  it('is one drawn for the first time once anything drawn of it changed under its id', () => {
    const first = request()
    const changes: Partial<typeof first>[] = [
      { notes: ['n', 'more'] }, { heading: [{ text: 'Switch it off', label: false }] }, { type: 'gate' }, { revoke: { kind: 'identity.revoke', root: 'a', field: 'b' } },
      { asker: 'Asked by you, in this window' },
    ]
    for (const change of changes) {
      const drawn = controls(draw({ request: request(change) }, { ...past, request: requestKey(first) }))
      expect(drawn, JSON.stringify(change)).toContain('Cancel grey')
      expect(drawn.find(each => each.startsWith('Confirm')), JSON.stringify(change)).toContain('Confirm disabled')
    }
    expect(requestKey(request())).toBe(requestKey(first))
    expect(requestKey(request({ id: 'r2' }))).not.toBe(requestKey(first))
  })

  // A plugin that keeps asking would else keep Confirm grey (EP-88)
  it('is the same one with another request behind it', () => {
    const shown = (over: Partial<Screen>) => drawnOf({ screen: { ...empty, request: request(), ...over }, note: null, refused: false, asked: null }).key
    expect(shown({ behind: 1, next: 'Switch lock off' })).toBe(shown({}))
    expect(controls(draw({ request: request(), behind: 3, next: 'Switch lock off' }))).toEqual(['Cancel', 'Confirm'])
  })

  // Main answers from the page's word that it is drawn. A main kept busy or one that never answers leaves the way out (EP-88)
  it('keeps Confirm and Install grey until main says nothing is left, and never Cancel, the choices of the stopped mode, Restart or Quit', () => {
    const all = { stopped: { control: 'gate', lines: ['l'], choices: ['retry' as const, 'switch-off' as const, 'quit' as const] }, request: request(), installing: found() }
    const free = ['Try again', 'Start without the gate', 'Quit', 'Cancel']
    expect(controls(draw(all, { ...past, main: UNHEARD }))).toEqual([...free, 'Confirm grey', 'input', 'Cancel', 'Install grey'])
    // Past the input delay alone, which is all an Install waits for
    expect(controls(draw(all, { ...past, main: { ...UNHEARD, input: true } }))).toEqual([...free, 'Confirm grey', 'input', 'Cancel', 'Install'])
    expect(controls(draw(all))).toEqual([...free, 'Confirm', 'input', 'Cancel', 'Install'])
    expect(controls(renderToStaticMarkup(<Failed page={page} grey={false} />))).toEqual(['Restart hetu', 'Quit'])
  })

  it('says why Confirm waits under it, in room that is there before and after', () => {
    const line = (says: Armed['main']['says'], over: Partial<Screen> = {}) =>
      /<p class="why-grey" data-room="([^"]*)" aria-live="polite"><span>(.*?)<\/span><\/p><\/div><\/section>/.exec(draw({ request: request(), ...over }, { ...past, main: { ...UNHEARD, says } }))!.slice(1)
    const silent = 'hetu can’t tell this window is drawn. Close it and open it again'
    expect(line(null)).toEqual([silent, ''])
    expect(line('busy')).toEqual([silent, 'hetu is busy, so Confirm waits'])
    expect(line('silent')).toEqual([silent, silent])
    // The startup flow's window can't be closed
    const due = silent.replace('Close it and open it again', 'Restart hetu')
    expect(line('silent', { startup: { steps: [], at: 0, suggested: '', due: true, held: null, left: null } })).toEqual([due, due])
    expect(draw({ installing: found() }, { ...past, main: { ...UNHEARD, says: 'silent' } })).not.toContain('why-grey')
  })

  it('greys its own controls and disables Install with its Confirm in the draw that shows it, as a new staging does, and as one just gone still does', () => {
    expect(controls(draw({ request: request(), installing: found() }, { ...past, request: null }))).toEqual(['Cancel grey', 'Confirm disabled', 'input', 'Cancel', 'Install disabled'])
    expect(controls(draw({ request: request(), installing: found() }, { ...past, staging: null }))).toEqual(['Cancel', 'Confirm disabled', 'input grey', 'Cancel grey', 'Install disabled'])
    expect(controls(draw({ request: request(), installing: found() }, { ...past, confirms: false }))).toEqual(['Cancel', 'Confirm disabled', 'input', 'Cancel', 'Install disabled'])
    expect(controls(draw({ installing: found() }, { ...past, request: null, confirms: false }))).toEqual(['input', 'Cancel', 'Install disabled'])
  })

  it('greys every control while the delay since the window showed or gained focus runs', () => {
    const all = { stopped: { control: 'gate', lines: ['l'], choices: ['retry' as const, 'quit' as const] }, request: request(), installing: found() }
    const during = draw(all, { ...past, focus: true })
    expect(controls(during)).toEqual(['Try again grey', 'Quit grey', 'Cancel grey', 'Confirm grey', 'input grey', 'Cancel grey', 'Install grey'])
    // Focus gained again takes no focus from a control that has it
    expect(controls(draw({ request: request() }, { ...past, focus: true }))).not.toContain('Confirm disabled grey')
  })

  it('says why while anything new holds its controls back and only then', () => {
    const shows = (over: Partial<Screen>, armed: Partial<Armed>) => holding(over, { ...past, ...armed })
    const both = { request: request(), installing: found() }
    expect(shows({ request: request() }, { request: null, confirms: false })).toBe(true)
    expect(shows({ request: request() }, { request: null })).toBe(true)
    expect(shows({ installing: found() }, { staging: null })).toBe(true)
    expect(shows(both, { staging: null })).toBe(true)
    // One just gone still holds the other's Confirm or Install
    expect(shows({ request: request() }, { confirms: false })).toBe(true)
    expect(shows({ installing: found() }, { confirms: false })).toBe(true)
    // Nothing on the page is held back
    expect(shows({}, { confirms: false })).toBe(false)
    expect(shows({ installing: { step: 'assets', heading: 'Pick', assets: [{ line: 'a.zip' }] } }, { confirms: false })).toBe(false)
    expect(shows(both, {})).toBe(false)
  })

  it('draws its heading focusable, the field in quotes apart and every string as text', () => {
    const markup = draw({ request: request({ heading: [{ text: 'Give ', label: false }, { text: '"<b>x</b>"', label: true }], notes: ['<img src=x>'], type: null }), behind: 2, next: 'Switch lock off' })
    expect(markup).toContain('<section class="request"><h1 tabindex="-1">Give <span class="label">&quot;&lt;b&gt;x&lt;/b&gt;&quot;</span></h1><p class="muted asker">Not asked in this window. hetu doesn’t say who asked</p><ul><li>&lt;img src=x&gt;</li></ul>')
    expect(markup).toContain('<p class="muted next">Next: Switch lock off, and 1 more waiting</p>')
    expect(markup).not.toContain('autofocus')
  })
})

describe('an install’s Confirm', () => {
  const grant = (id: string) => [`${id}: Read all your notes`, `${id}: Class 1, Reader`]
  const install = (notes: string[]) => draw({ request: request({ kind: 'plugin.install', notes }) })

  // Each plugin is drawn as its own block, so one whose head wasn't read would go unseen after a new one
  it.each(['replacing version 0.9.0', 'older than the version 2.0.0 it replaces'])('draws a plugin %s after a new one, with what it asks for', words => {
    const markup = install(['source', '"Tags" (tags), version 1.0.0', ...grant('tags'), `"Alpha" (alpha), version 1.0.0, ${words}`, ...grant('alpha')])
    expect(markup).toContain(`version 1.0.0, ${words}`)
    expect(markup.match(/Read all your notes/g)).toHaveLength(2)
  })

  it('takes no grant’s own words for another plugin’s head', () => {
    const planted = `search: ${grantSentence({ type: 'net.fetch', hosts: ['x (tags), version 1'] })}`
    const markup = install(['source', '"Search" (search), version 1.0.0', planted, 'search: Class 1, Reader', '"Tags" (tags), version 1.0.0', ...grant('tags')])
    expect(markup.match(/x \(tags\), version 1/g)).toHaveLength(1)
    expect(markup.match(/Read all your notes/g)).toHaveLength(1)
  })

  // A block holds only its own plugin's lines, so any other line after a head would go unseen
  it.each([
    ['a line of no plugin', 'left over'],
    ['a line of another plugin', 'search: Read the log'],
  ])('lists every line as it is, once, for %s under a head', (_name, stray) => {
    const notes = ['source', '"Search" (search), version 1.0.0', 'search: Class 1, Reader', '"Tags" (tags), version 1.0.0', 'tags: Keep data of its own', stray, 'tags: Class 1, Reader']
    expect(plansOf(notes)).toBeNull()
    const drawn = [...install(notes).matchAll(/<li>(.*?)<\/li>/g)].map(match => match[1]!.replaceAll('&quot;', '"'))
    expect(drawn).toEqual(notes)
  })
})

describe('a command grant in a request', () => {
  // The core words the commands with JSON.stringify of each one joined by a comma and a space, so the page reads them as they are
  const lines = (commands: string[][]) => {
    const markup = draw({ request: request({ kind: 'plugin.install', notes: [grantSentence({ type: 'exec', commands, env: [] })] }) })
    return [...markup.matchAll(/<span class="label">(.*?)<\/span>/g)].map(match => match[1]!.replaceAll('&quot;', '"'))
  }

  it('draws a command word holding `], [` as the core wrote it (D-676)', () => {
    expect(lines([['echo', 'a], [b']])).toEqual(['echo "a], [b"'])
  })

  it('still draws two commands as two lines (D-676)', () => {
    expect(lines([['git', 'status'], ['git', 'log']])).toEqual(['git status', 'git log'])
  })
})

describe('what Install found', () => {
  it('holds Install back with nothing ticked and while its request is on its way', () => {
    expect(controls(draw({ installing: found({ ready: false }) }))).toEqual(['input', 'Cancel', 'Install grey'])
    expect(controls(draw({ installing: found({ busy: true }) }))).toEqual(['input grey', 'Cancel', 'Install grey'])
  })

  it('draws each plugin with its tick, class, grants and why, in the place and with the labels it had', () => {
    const markup = draw({ installing: found() })
    expect(markup).toContain('<section class="request installing" aria-labelledby="installing-heading"><h1 id="installing-heading" tabindex="-1">Install these plugins</h1><p>From the zip &quot;p.zip&quot;</p><p class="unsigned">unsigned</p>')
    expect(markup).toContain('<input type="checkbox" data-key="tick:p" checked=""/> p, version 1</label></legend><p>Class 1 · replaces version 1.0.0</p><ul aria-label="What p may do"><li>It asks for nothing</li></ul><ul class="why" aria-label="Why p has its class"><li>why</li></ul></fieldset>')
  })

  it('draws Cancel and Install in one bar after every card, with the count ticked', () => {
    const markup = draw({ installing: found({ count: '1 of 2 ticked', leftOut: 'Left out: c 1' }) })
    expect(markup).toContain('<p class="unsigned">unsigned</p><p>Left out: c 1</p><fieldset>')
    expect(markup).toMatch(/<\/fieldset><div class="install-bar"><p class="ticked">1 of 2 ticked<\/p><button type="button">Cancel<\/button><button type="button">Install<\/button><\/div><\/section>/)
    expect(markup).not.toContain('<details')
  })

  it('says the word of a plugin that can’t install beside why, and none on one that can', () => {
    const [row] = (found() as Extract<InstallBox, { step: 'found' }>).plugins
    const markup = draw({ installing: found({ plugins: [row, { ...row, id: 'q', problem: 'It can’t be installed' }] }) })
    expect(markup.match(/<p class="note">.*?<\/p>/g)).toEqual(['<p class="note"><span class="state" data-status="deny">REFUSED</span> It can’t be installed</p>'])
  })

  it('offers Cancel alone when every plugin found is left out', () => {
    const markup = draw({ installing: found({ plugins: [], ready: false, count: '0 of 0 ticked', leftOut: 'Every plugin' }) })
    expect(controls(markup)).toEqual(['Cancel'])
    expect(markup).toContain('>Nothing to install</h1><p>From the zip &quot;p.zip&quot;</p><p>Every plugin</p>')
    expect(markup).not.toContain('ticked')
    expect(markup).not.toContain('install-bar')
  })

  it('draws a release’s zips to pick from with no delay of their own', () => {
    expect(controls(draw({ installing: { step: 'assets', heading: 'Pick', assets: [{ line: 'a.zip' }, { line: 'b.zip' }] } }, { ...past, staging: null }))).toEqual(['a.zip', 'b.zip', 'Cancel'])
  })
})

describe('the order of what waits', () => {
  it('is the stopped mode, the request, the install and the note, each in its class', () => {
    const markup = draw({ stopped: { control: 'log', lines: ['l'], choices: ['switch-off'] }, request: request(), installing: found() }, past, 'a note')
    expect([...markup.matchAll(/<(?:section|p) class="(stopped|request|request installing|note)"/g)].map(match => match[1])).toEqual(['stopped', 'request', 'request installing', 'note'])
    expect(controls(markup)[0]).toBe('Start without the log')
  })
})

describe('the note', () => {
  const note = (markup: string) => /<p class="note"[^>]*>[^<]*<\/p>$/.exec(markup)?.[0]
  it('is read aloud where it is drawn, in a place there before it', () => {
    expect(note(draw({}))).toBe('<p class="note" aria-live="polite"></p>')
    expect(note(draw({}, past, 'a note'))).toBe('<p class="note" aria-live="polite">a note</p>')
    expect(note(draw({ stopped: { control: 'log', lines: ['l'], choices: ['quit'] } }))).toBe('<p class="note" aria-live="polite"></p>')
  })

  // In the element read aloud, so the word is heard with the note
  it('says REFUSED before one that says a change was refused, or draws its own first word as it', () => {
    const last = (text: string, refused: boolean) => draw({}, past, text, refused).match(/<p class="note".*<\/p>$/)![0]
    const word = (text: string) => `<span class="state" data-status="deny">${text}</span>`
    expect(last('That request is gone', true)).toBe(`<p class="note" aria-live="polite">${word('REFUSED')} That request is gone</p>`)
    expect(last('Refused: forbidden', true)).toBe(`<p class="note" aria-live="polite">${word('Refused')}: forbidden</p>`)
    expect(last('Installed a, Refused, unknown', false)).toBe('<p class="note" aria-live="polite">Installed a, Refused, unknown</p>')
    expect(last('unknown', true)).toBe(`<p class="note" aria-live="polite">${word('REFUSED')} unknown</p>`)
  })
})

// D-858: a note beside Install for what was refused or failed carries its word in deny and Dismiss, a stop or a prompt
// neither
describe('a note beside the Install controls', () => {
  const beside = (said: Omit<Said, 'place'>) => renderToStaticMarkup(<Answer said={{ place: 'install', ...said }} page={page} grey={false} />)
  const word = (text: string) => `<span class="state" data-status="deny">${text}</span>`
  it('draws REFUSED or FAILED before the note with Dismiss, and a plain one alone', () => {
    const refused = beside({ note: 'It is too big', denied: 'REFUSED' })
    expect(refused).toContain(`${word('REFUSED')} It is too big`)
    expect(controls(refused)).toEqual(['Dismiss'])
    const failed = beside({ note: 'GitHub could not be reached', denied: 'FAILED' })
    expect(failed).toContain(`${word('FAILED')} GitHub could not be reached`)
    expect(failed).not.toContain('REFUSED')
    expect(controls(failed)).toEqual(['Dismiss'])
    const plain = beside({ note: 'The download was stopped', denied: null })
    expect(plain).not.toContain('data-status')
    expect(controls(plain)).toEqual([])
  })

  // A refusal the page has no words for starts with Refused itself, which is its word
  it('draws a refusal the page has no words for under its own first word alone, with Dismiss', () => {
    const odd = beside({ note: 'Refused: odd', denied: 'REFUSED' })
    expect(odd).toContain(`${word('Refused')}: odd`)
    expect(odd).not.toContain('REFUSED')
    expect(controls(odd)).toEqual(['Dismiss'])
  })

  // An Install note whose tab was left before it came refused no Confirm, so it is never drawn in the box of a request
  // waiting above the tabs, where a refused Confirm is said
  it('draws FAILED outside the box of a request waiting above the tabs, and a Confirm’s refusal in it', () => {
    const waiting = (said: Said) => renderToStaticMarkup(<Waiting shown={{ screen: { ...empty, tab: 'switches', request: request() }, note: null, refused: false, asked: null, said: [said] }} armed={past} page={page} />)
    const parts = (markup: string) => {
      const at = markup.lastIndexOf('<p class="note" aria-live="polite">')
      return { box: markup.slice(0, at), below: markup.slice(at) }
    }
    const install = parts(waiting({ place: 'install', note: 'GitHub could not be reached', denied: 'FAILED' }))
    expect(install.box).not.toContain('GitHub could not be reached')
    expect(install.below).toBe(`<p class="note" aria-live="polite">${word('FAILED')} GitHub could not be reached</p>`)
    const confirm = parts(waiting({ place: 'identity:0', note: 'That request is gone', denied: 'REFUSED' }))
    expect(confirm.box).toContain(`${word('REFUSED')} That request is gone`)
    expect(confirm.below).toBe('<p class="note" aria-live="polite"></p>')
  })

  it('draws FAILED above the tabs too, where a note beside Install goes when its place isn’t shown', () => {
    const shown = { screen: { ...empty, tab: 'switches' as const }, note: null, refused: false, asked: null, said: [{ place: 'install', note: 'GitHub could not be reached', denied: 'FAILED' as const }] }
    const markup = renderToStaticMarkup(<Waiting shown={shown} armed={past} page={page} />)
    expect(markup).toContain(`<p class="note" aria-live="polite">${word('FAILED')} GitHub could not be reached</p>`)
  })
})

// What the person's own press brought back keeps nothing still, so the window lets it grow below what was pressed. What
// came on its own, a request or a change in the core's list, keeps the first row in view where it was
describe('what keeps the first row still', () => {
  const shown = (over: Partial<Screen>, said: Said[] = []) => ({ screen: { ...empty, tab: 'plugins' as const, ...over }, note: null, refused: false, asked: null, said })
  const note: Said = { place: 'install', note: 'Not a link to GitHub', denied: 'REFUSED' }
  it('keeps the row for a request that came unpressed and for a change in the list', () => {
    const before = pressedBack(shown({}))
    expect(pressedBack(shown({ request: request() }))).toBe(before)
    expect(pressedBack(shown({ gateOff: true, behind: 2 }))).toBe(before)
    expect(pressedBack(shown({ request: request() }, [note]))).toBe(pressedBack(shown({}, [note])))
  })

  it('lets it go for a note beside Install that came or changed, but not for one drawn above the tabs', () => {
    const before = pressedBack(shown({}))
    expect(pressedBack(shown({}, [note]))).not.toBe(before)
    expect(pressedBack(shown({}, [{ ...note, note: 'GitHub could not be reached', denied: 'FAILED' }]))).not.toBe(pressedBack(shown({}, [note])))
    expect(pressedBack(shown({ tab: 'switches' }, [note]))).toBe(pressedBack(shown({ tab: 'switches' })))
  })
})

describe('a draw that throws', () => {
  it('leaves Restart and Quit and no Confirm', () => {
    expect(Failsafe.getDerivedStateFromError()).toEqual({ failed: true })
    const markup = renderToStaticMarkup(<Failed page={page} grey={false} />)
    expect(controls(markup)).toEqual(['Restart hetu', 'Quit'])
    expect(markup).toContain('hetu couldn’t draw this window')
    expect(controls(renderToStaticMarkup(<Failed page={page} grey={true} />))).toEqual(['Restart hetu grey', 'Quit grey'])
  })
})
