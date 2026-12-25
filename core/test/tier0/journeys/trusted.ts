// The trusted window's steps the first-run journeys share: a press once main's delay ran out and the delay check every
// Confirm goes through
import type { Locator, Page } from 'playwright'
import { expect } from 'vitest'
import { Dropped } from '../input.ts'
import { armed, until, type Instance } from '../instance.ts'
import { counted, type Logged } from '../log.ts'
import { rowOf } from '../../trusted-rows.ts'
import { FIRST_IN_LINE_MS } from '../../../api/trusted.ts'
import { CORE_ANSWER, DRAWN, PAGE_MARK_SLACK } from '../../waits.ts'

export const EMITTED_FOCUS = 'emitted focus on the trusted window in the press\'s own task, to press inside its input delay'

// How long the trusted window must go without drawing before a press, and the most a press waits for that. Its draws
// after one change come a few ms apart, as after an install its two plugins starting redraw it about 10 ms apart
export const QUIET_MS = 250
const QUIET_WAIT_MS = DRAWN

// Waits until the page has added or removed no element for QUIET_MS. The trusted window draws itself whole on each
// change it hears, replacing every control, so a press during a draw goes to the copy that took the control's place
// (T-50's journey, 2026-11-28)
export async function settled(page: Page): Promise<void> {
  const quiet = await page.evaluate(([quietMs, waitMs]) => new Promise<boolean>(resolve => {
    const began = Date.now()
    let last = began
    const observer = new MutationObserver(() => { last = Date.now() })
    observer.observe(document.body, { childList: true, subtree: true })
    // A sampler that checks each 25 ms whether the page has been quiet long enough, so it measures and the limit is waitMs
    const timer = setInterval(() => {
      const now = Date.now()
      if (now - last < quietMs && now - began < waitMs) return
      clearInterval(timer)
      observer.disconnect()
      resolve(now - last >= quietMs)
    }, 25)
  }), [QUIET_MS, QUIET_WAIT_MS] as const)
  if (!quiet) throw new Error(`${page.url()} kept drawing for ${QUIET_WAIT_MS} ms, never ${QUIET_MS} ms without a draw to press in`)
}

// A press on a trusted window control once main's delay on the window ran out and the page stopped drawing. armed
// reads the harness's own record of main's restarts, since main's delay is held where no test reaches it, so a press
// main still drops says the delay never armed or restarted on something the record missed
export async function pressArmed(instance: Instance, target: Locator): Promise<void> {
  await armed(instance.app, target.page().url())
  // A Confirm or Install waits for main's own count too, which the page asks main for
  await until(async () => await target.isEnabled(), `the control pressed let go by the page: ${target}`, DRAWN)
  await settled(target.page())
  await instance.click(target).catch((err: unknown) => {
    if (err instanceof Dropped) throw new Error(`the delay never armed: main still dropped the press after the harness read its delay as run out on ${target.page().url()}`)
    throw err
  })
}

// A plugin's row on the Plugins tab, opened by its fold so the actions it keeps apart are drawn, pressed through main's
// route. The row's key is `<from>:<id>` as the page makes it, folder:links for a plugin of the plugin folder
export async function openRow(instance: Instance, trusted: Page, key: string): Promise<Locator> {
  const row = rowOf(trusted, key)
  // The row's own head, found by the row and not by a name, which two plugins may share
  const fold = row.locator('[data-head]')
  await drawn(fold, `the row of ${key}`)
  if (await fold.getAttribute('aria-expanded') !== 'true') await pressArmed(instance, fold)
  await until(async () => await fold.getAttribute('aria-expanded') === 'true', `the row of ${key} open`)
  return row
}

// What the page says, for a failure to name what was on screen instead
export const shown = async (page: Page) => (await page.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 800)

// Waits for a control to be drawn, failing with what the page shows instead
export async function drawn(target: Locator, what: string, ms = DRAWN): Promise<void> {
  await until(async () => await target.count() === 1, what, ms).catch(async () => {
    throw new Error(`never saw ${what}. The trusted window shows: ${await shown(target.page())}`)
  })
}

// Whether a control is drawn, with whether it was disabled when first seen, read in the same poll that finds it so the
// page's delay since the draw has barely begun
export function firstSeen(target: Locator): { seen: () => Promise<boolean>, disabled: () => boolean | null } {
  let disabled: boolean | null = null
  return {
    seen: async () => {
      if (await target.count() !== 1) return false
      disabled ??= await target.isDisabled()
      return true
    },
    disabled: () => disabled,
  }
}

// The Confirm of the request whose box says asking, the removal's by its words as the window draws them
export const requestConfirm = (page: Page, asking: string) => page.locator('section.request', { hasText: asking }).getByRole('button', { name: 'Confirm', exact: true })

// What the page notes of a request's Confirm by its own clock: when it was first drawn, whether it was disabled then and
// when it first wasn't
type GreyRecord = { inserted: number | null, disabled: boolean | null, live: number | null }
const GREY_RECORD = 'hetuGreyRecord'

// What pressDrawing read, for throughDelay: whether the page drew the Confirm disabled and how long it held it so
export type Drawing = { drawnDisabled: boolean | null, greyMs: () => Promise<number | null> }

// A press that draws a request's Confirm, Remove drawing the removal's. A MutationObserver set in the page before the
// press, as settled keeps one, notes the Confirm as it is drawn and as it is let go, so no read comes late under any
// load (T-50). The page's grey of FIRST_IN_LINE_MS is the Confirm's disabled, so that is what it reads. The first one
// drawn counts, as a redraw that replaces it keeps its delay
export async function pressDrawing(instance: Instance, pressed: Locator, asking: string, what: string): Promise<Drawing> {
  const page = pressed.page()
  expect(await requestConfirm(page, asking).count(), `${what} drawn before the press that draws it`).toBe(0)
  await page.evaluate(([key, words]) => {
    const record: GreyRecord = { inserted: null, disabled: null, live: null }
    Object.assign(window, { [key]: record })
    const confirm = () => [...document.querySelectorAll('section.request')]
      .filter(section => section.textContent?.includes(words))
      .flatMap(section => [...section.querySelectorAll('button')])
      .find(button => button.textContent === 'Confirm')
    const observer = new MutationObserver(() => {
      const button = confirm()
      if (button === undefined) return
      const now = performance.now()
      record.inserted ??= now
      record.disabled ??= button.disabled
      if (button.disabled) return
      record.live = now
      observer.disconnect()
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled'] })
  }, [GREY_RECORD, asking] as const)
  const read = () => page.evaluate(key => (window as unknown as Record<string, GreyRecord>)[key], GREY_RECORD)
  await pressArmed(instance, pressed)
  await until(async () => (await read()).inserted !== null, what, DRAWN).catch(async () => {
    throw new Error(`never saw ${what}. The trusted window shows: ${await shown(page)}`)
  })
  const greyMs = async () => {
    const { inserted, live } = await read()
    return inserted === null || live === null ? null : live - inserted
  }
  return { drawnDisabled: (await read()).disabled, greyMs }
}

// The delay check of a control that waits it out, a Confirm or Install. Drawn just now, the page holds it disabled for
// the delay, read as soon as it is seen. drawnNow false skips that for one drawn while the window was behind,
// drawnDisabled hands in a read taken earlier and greyMs how long the page held it disabled from its draw, which must
// be FIRST_IN_LINE_MS. Once the page lets it go, a press with focus emitted on the window in
// its own task, as the window gaining focus restarts main's delay, counts for nothing: main hears it and the router
// refuses what it sends, with nothing logged. approves false skips that for a control whose press waits for a Confirm of
// its own, which the delay doesn't hold. A press after the delay is logged once and lands. Only the focus restart is pressed inside here: the show and load restarts
// need the window really shown, so they are on Han's screen list
export async function throughDelay(instance: Instance, target: Locator, records: Logged, landed: () => Promise<boolean>, what: string, drawnNow: boolean | { drawnDisabled: boolean | null, greyMs?: () => Promise<number | null> } = true, approves = true): Promise<void> {
  const first = firstSeen(target)
  await until(first.seen, what, DRAWN).catch(async () => {
    throw new Error(`never saw ${what}. The trusted window shows: ${await shown(target.page())}`)
  })
  const disabled = typeof drawnNow === 'object' ? drawnNow.drawnDisabled : drawnNow ? first.disabled() : null
  if (drawnNow !== false) expect(disabled, `${what} drawn disabled for the delay`).toBe(true)
  await until(async () => await target.isEnabled(), `${what} let go by the page`)
  if (typeof drawnNow === 'object' && drawnNow.greyMs !== undefined) {
    expect(await drawnNow.greyMs(), `${what} held disabled for FIRST_IN_LINE_MS from its draw`).toBeGreaterThanOrEqual(FIRST_IN_LINE_MS - PAGE_MARK_SLACK)
  }
  const before = await counted(instance.data, records)
  if (approves) {
    instance.harnessed(EMITTED_FOCUS)
    await instance.click(target, { emit: 'focus' })
    // Quiet before a check that nothing was logged for the press inside the delay
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(await counted(instance.data, records), `${records.event} logged for a press inside the delay`).toBe(before)
    expect(await landed(), `${what} landed from a press inside the delay`).toBe(false)
  }

  await pressArmed(instance, target)
  await until(landed, `what ${what} does`)
  // The log is written beside what the press does, so it is read until it holds the record, then once more after
  await until(async () => await counted(instance.data, records) > before, `${records.event} logged`, CORE_ANSWER)
  // Quiet before a check that the press was logged once and not twice
  await new Promise(resolve => setTimeout(resolve, 300))
  expect(await counted(instance.data, records), `${records.event} logged for one press after the delay`).toBe(before + 1)
}
