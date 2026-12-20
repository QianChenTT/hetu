import { describe, expect, it } from 'vitest'
import type { CoreStatus } from '../api/actions.ts'
import { type ChangeKind, changeKinds } from '../api/changes.ts'
import { CoreLink } from '../frontend/editor/link.ts'
import { settle } from './editor-fakes.ts'
import { type BannerLine, bannerLines, noticeText, Shell, type Notice } from '../frontend/editor/shell.ts'

const calm: CoreStatus = {
  policyJobs: { gate: 'on', 'grant-risk-classifier': 'on' },
  crashed: [],
  devMode: [],
  allowUnsigned: 0,
  skipVerification: false,
  modulesOff: [],
  logWrites: true,
  luoshuPicked: true,
  pending: [],
  stopped: null,
  suspect: [],
}

describe('the banner', () => {
  it('says nothing while every policy job is on and nothing is weakened', () => {
    expect(bannerLines(calm)).toEqual([])
  })

  it('names each policy job not on, the plugins down, each switch that weakens a check and a luoshu not picked', () => {
    expect(bannerLines({
      policyJobs: { gate: 'off', 'grant-risk-classifier': 'absent' },
      crashed: ['git', 'search'],
      devMode: ['notes'],
      allowUnsigned: 2,
      skipVerification: true,
      modulesOff: ['flood-control', 'heartbeat', 'recording', 'security-view', 'luoshu'],
      logWrites: false,
      luoshuPicked: false,
      pending: [],
      stopped: null,
      suspect: ['switches', 'plugins'],
    }).map(line => line.text)).toEqual([
      'state files that failed their check at start: switches, plugins',
      'gate: off', 'grant-risk-classifier: absent', 'Plugins not running: "git", "search"', 'dev mode: notes', '2 plugin builds trusted with no signature',
      'verification skipped', 'flood-control off', 'heartbeat off', 'recording off', 'security-view off', 'notes access off', "the log can't write",
      'no notes folder is picked yet',
    ])
  })

  it('says in words which plugins are not running', () => {
    expect(bannerLines({ ...calm, crashed: ['git'] }).map(line => line.text)).toEqual(['Plugin not running: "git"'])
    expect(bannerLines({ ...calm, crashed: ['git', 'search'] }).map(line => line.text)).toEqual(['Plugins not running: "git", "search"'])
  })

  it('says a notes folder not picked in words that name the step', () => {
    expect(bannerLines({ ...calm, luoshuPicked: false }).map(line => line.text)).toEqual(['no notes folder is picked yet'])
  })

  it('leaves the unsigned builds line out only while its count is the hidden one', () => {
    const status = { ...calm, allowUnsigned: 2, skipVerification: true }
    expect(bannerLines(status, 2).map(line => line.text)).toEqual(['verification skipped'])
    expect(bannerLines(status, 3).map(line => line.text)).toEqual(['2 plugin builds trusted with no signature', 'verification skipped'])
  })

  it('gives a hide control to the unsigned builds line alone, named by what it hides', () => {
    const lines = bannerLines({
      policyJobs: { gate: 'off', 'grant-risk-classifier': 'absent' },
      crashed: ['git'],
      devMode: ['notes'],
      allowUnsigned: 2,
      skipVerification: true,
      modulesOff: ['recording'],
      logWrites: false,
      luoshuPicked: false,
      pending: [],
      stopped: null,
      suspect: ['switches'],
    })
    expect(lines.filter(line => line.hide !== null)).toEqual([
      { text: '2 plugin builds trusted with no signature', hide: { name: 'Hide: 2 plugin builds trusted with no signature', count: 2 } },
    ])
  })
})

// The bridge the preload gives the page: what the page sent, and messages from the core to it
function bridge() {
  const sent: Record<string, unknown>[] = []
  let listener: ((message: unknown) => void) | null = null
  return {
    sent,
    bridge: { send: (message: unknown) => sent.push(message as Record<string, unknown>), listen: (next: (message: unknown) => void) => { listener = next } },
    hears: (message: unknown) => listener?.(message),
  }
}

describe('the notices', () => {
  // The notice names the plugin whose call raised it, so a prompt a plugin drew can't pass for the core's
  it('names the plugin a request waits for, or the change when none is named', () => {
    // The id in quotes, since an id like hetu-needs-this-click-confirm reads as a sentence
    expect(noticeText({ id: 'r1', kind: 'item.on', plugin: 'search' })).toBe('The plugin "search" asks to use something for the first time')
    expect(noticeText({ id: 'r2', kind: 'plugin.approve', plugin: 'alpha' })).toBe('New plugin found: "alpha"')
    expect(noticeText({ id: 'r3', kind: 'plugin.update', plugin: 'alpha' })).toBe('An update for "alpha" is waiting')
    expect(noticeText({ id: 'r4', kind: 'skipVerification', plugin: null })).toBe('Skipping the hash checks at every start is waiting for you')
    expect(noticeText({ id: 'r5', kind: 'plugin.off', plugin: 'gate' })).toBe('Switching off "gate" is waiting for you')
  })

  it('says a folder pick in words', () => {
    expect(noticeText({ id: 'r1', kind: 'luoshu.pick', plugin: null })).toBe('A notes folder is waiting for you to confirm')
  })

  // Every kind against its literal sentence. A plugin's id shows in quotes where the change names one
  const sentences: [ChangeKind, string | null, string][] = [
    ['plugin.approve', 'alpha', 'New plugin found: "alpha"'],
    ['plugin.update', 'alpha', 'An update for "alpha" is waiting'],
    ['plugin.install', null, 'Plugins to install are waiting for you to confirm'],
    ['plugin.on', 'alpha', 'Switching on "alpha" is waiting for you'],
    ['plugin.off', 'alpha', 'Switching off "alpha" is waiting for you'],
    ['plugin.remove', 'alpha', 'Removing "alpha" is waiting for you'],
    ['plugin.clearStorage', 'alpha', 'Clearing the storage of "alpha" is waiting for you'],
    ['plugin.reset', 'alpha', 'Resetting "alpha" is waiting for you'],
    ['grant.widen', 'alpha', 'A wider grant for "alpha" is waiting for you'],
    ['grant.narrow', 'alpha', 'A narrower grant for "alpha" is waiting for you'],
    ['item.on', 'alpha', 'The plugin "alpha" asks to use something for the first time'],
    ['item.off', 'alpha', 'Stopping "alpha" from using something is waiting for you'],
    ['luoshu.pick', null, 'A notes folder is waiting for you to confirm'],
    ['devMode', 'alpha', 'A dev mode change for "alpha" is waiting for you'],
    ['exec.anyCommand', 'alpha', 'A change to the commands exec runs for "alpha" is waiting for you'],
    ['skipVerification', null, 'Skipping the hash checks at every start is waiting for you'],
    ['confirmOff', null, 'Applying changes made in the trusted window without a Confirm is waiting for you'],
    ['allowUnsigned', null, 'Trusting an unsigned build is waiting for you'],
    ['limit.set', 'alpha', 'A limit change for "alpha" is waiting for you'],
    ['limit.set', null, 'A limit change for every plugin is waiting for you'],
    ['identity.revoke', null, 'Revoking a client is waiting for you'],
    ['class.raised', 'alpha', 'The plugin "alpha" moved up a class with no Confirm'],
    ['identity.ask', 'alpha', 'A client asks for access through "alpha"'],
    ['consent.ask', 'alpha', 'A client asks to connect through "alpha"'],
  ]

  it.each(sentences)('says %s with %s as %j', (kind, plugin, text) => {
    expect(noticeText({ id: 'r', kind, plugin })).toBe(text)
  })

  it('has a sentence for every kind', () => {
    expect(new Set(sentences.map(([kind]) => kind))).toEqual(new Set([...changeKinds, 'class.raised', 'identity.ask', 'consent.ask']))
  })
})

describe('the shell', () => {
  function started(now = { at: 0 }) {
    const made = bridge()
    const drawn: { lines: BannerLine[], notices: Notice[] }[] = []
    const link = new CoreLink(made.bridge)
    link.start()
    const shell = new Shell(link, (lines, notices) => drawn.push({ lines, notices }), () => now.at)
    shell.start()
    return { ...made, drawn, shell, now }
  }

  it('subscribes to core.status and core.quitting, reads the status and draws the banner, then reads it again on each core.status, acking each event', async () => {
    const { sent, drawn, hears } = started()
    expect(sent.map(message => [message.action, message.args])).toEqual([
      ['events.subscribe', { topics: ['core.status', 'core.quitting'] }], ['core.status', undefined],
    ])
    hears({ v: 1, kind: 'reply', id: sent[1].id, ok: true, result: { ...calm, luoshuPicked: false } })
    await settle()
    expect(drawn).toEqual([{ lines: [{ text: 'no notes folder is picked yet', hide: null }], notices: [] }])
    hears({ v: 1, kind: 'event', topic: 'core.status', seq: 7 })
    expect(sent.slice(2)).toEqual([{ v: 1, kind: 'ack', seq: 7 }, expect.objectContaining({ kind: 'call', action: 'core.status' })])
    hears({ v: 1, kind: 'event', topic: 'core.quitting', seq: 8 })
    expect(sent.slice(4)).toEqual([{ v: 1, kind: 'ack', seq: 8 }])
  })

  it('draws nothing from a refusal or a reply it didn’t ask for', () => {
    const { sent, drawn, hears } = started()
    hears({ v: 1, kind: 'reply', id: sent[1].id, ok: false, refusal: { code: 'starting' } })
    hears({ v: 1, kind: 'reply', id: 999, ok: true, result: calm })
    hears(null)
    expect(drawn).toEqual([])
  })

  it('draws a notice for each request waiting', async () => {
    const { sent, drawn, hears } = started()
    hears({ v: 1, kind: 'reply', id: sent[1].id, ok: true, result: { ...calm, pending: [{ id: 'r1', kind: 'item.on', plugin: 'search' }] } })
    await settle()
    expect(drawn[0].notices).toEqual([{ id: 'r1', text: 'The plugin "search" asks to use something for the first time' }])
  })

  // A plugin can time its call under a click, so the click that lands as the notice appears opens nothing
  it('opens the trusted window from a notice only once the notice has been on screen FIRST_IN_LINE_MS (D-878)', async () => {
    const { sent, hears, shell, now } = started()
    now.at = 5000
    hears({ v: 1, kind: 'reply', id: sent[1].id, ok: true, result: { ...calm, pending: [{ id: 'r1', kind: 'item.on', plugin: 'search' }] } })
    await settle()
    now.at = 5999
    shell.open('r1')
    expect(sent.slice(2)).toEqual([])
    now.at = 6000
    shell.open('r1')
    expect(sent.slice(2)).toEqual([expect.objectContaining({ action: 'app.openSecurity', args: { requestId: 'r1' } })])
  })

  it('opens nothing for a notice it never drew', () => {
    const { sent, shell } = started()
    shell.open('r9')
    expect(sent.slice(2)).toEqual([])
  })

  it('opens the plugin list from its own button at once', () => {
    const { sent, shell } = started()
    shell.open()
    expect(sent.slice(2)).toEqual([expect.objectContaining({ action: 'app.openSecurity', args: undefined })])
  })

  // Answers the newest core.status read
  async function answered(made: ReturnType<typeof started>, status: CoreStatus) {
    made.hears({ v: 1, kind: 'reply', id: made.sent.findLast(message => message.action === 'core.status')!.id, ok: true, result: status })
    await settle()
  }

  // The core says the status changed and answers the read that follows
  async function changed(made: ReturnType<typeof started>, status: CoreStatus) {
    made.hears({ v: 1, kind: 'event', topic: 'core.status', seq: 1 })
    await answered(made, status)
  }

  const texts = (made: ReturnType<typeof started>) => made.drawn.at(-1)!.lines.map(line => line.text)
  const unsigned = { ...calm, allowUnsigned: 2, skipVerification: true, luoshuPicked: false }
  const others = ['verification skipped', 'no notes folder is picked yet']
  const all = ['2 plugin builds trusted with no signature', ...others]

  it('hides the unsigned builds line at once and leaves every other line and notice', async () => {
    const made = started()
    await answered(made, { ...unsigned, pending: [{ id: 'r1', kind: 'item.on', plugin: 'search' }] })
    expect(texts(made)).toEqual(all)
    const { notices } = made.drawn.at(-1)!
    expect(notices).toHaveLength(1)
    made.shell.hideUnsigned(2)
    expect(made.drawn).toHaveLength(2)
    expect(texts(made)).toEqual(others)
    expect(made.drawn.at(-1)!.notices).toEqual(notices)
  })

  it('leaves the banner with no line when the hidden one was its only one', async () => {
    const made = started()
    await answered(made, { ...calm, allowUnsigned: 1 })
    made.shell.hideUnsigned(1)
    expect(made.drawn.at(-1)!.lines).toEqual([])
  })

  it('keeps the line hidden while the count stays and other lines change', async () => {
    const made = started()
    await answered(made, unsigned)
    made.shell.hideUnsigned(2)
    await changed(made, { ...unsigned, crashed: ['git'] })
    expect(texts(made)).toEqual(['Plugin not running: "git"', ...others])
  })

  it.each([1, 3])('shows the line again once the count is %i and keeps it when the count goes back', async count => {
    const made = started()
    await answered(made, unsigned)
    made.shell.hideUnsigned(2)
    await changed(made, { ...unsigned, allowUnsigned: count })
    expect(texts(made)).toEqual([`${count} plugin build${count === 1 ? '' : 's'} trusted with no signature`, ...others])
    await changed(made, unsigned)
    expect(texts(made)).toEqual(all)
  })

  it('forgets the hiding once no build is trusted unsigned', async () => {
    const made = started()
    await answered(made, unsigned)
    made.shell.hideUnsigned(2)
    await changed(made, { ...unsigned, allowUnsigned: 0 })
    expect(texts(made)).toEqual(others)
    await changed(made, unsigned)
    expect(texts(made)).toEqual(all)
  })

  it('hides nothing for a count that is not the one on the banner', async () => {
    const made = started()
    made.shell.hideUnsigned(2)
    expect(made.drawn).toEqual([])
    await answered(made, unsigned)
    made.shell.hideUnsigned(1)
    expect(texts(made)).toEqual(all)
    await changed(made, { ...unsigned, allowUnsigned: 1 })
    expect(texts(made)).toContain('1 plugin build trusted with no signature')
  })

  it('keeps the hiding in the page alone, sends the core nothing and shows the line to the next shell', async () => {
    const made = started()
    await answered(made, unsigned)
    const before = made.sent.length
    made.shell.hideUnsigned(2)
    expect(made.sent).toHaveLength(before)
    const next = started()
    await answered(next, unsigned)
    expect(texts(next)).toEqual(all)
  })
})
