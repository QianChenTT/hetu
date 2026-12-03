import type { Locator, Page } from 'playwright'

// Where the trusted window's tests find a row and a switch, so a change to how they are drawn is one edit. key is
// `<from>:<id>` as the page's rowKeyOf makes it, for example folder:reader or core:gate
export const rowOf = (scope: Page | Locator, key: string): Locator => scope.locator(`section.entry[data-row="${key}"]`)

// A switch is a button with role switch and its name in aria-label. A grant's name may end with its commands in brackets
// to tell two of one plugin apart, so the name matches whole with or without them
export const switchOf = (scope: Page | Locator, name: string): Locator =>
  scope.locator(`button[role=switch][aria-label="${name}"], button[role=switch][aria-label^="${name} ("]`)

// Limits opens on Default, so its list is opened by the Customize radio and one limit's field by its Change button. A
// list already open is left as it is
export async function editLimit(page: Page, label: string): Promise<void> {
  const customize = page.getByRole('radio', { name: 'Customize', exact: true })
  if (await customize.getAttribute('aria-checked') !== 'true') await customize.click()
  await page.getByRole('button', { name: `Change ${label}`, exact: true }).click()
}

// The Install controls sit in a fold on the Plugins tab, open of itself with no plugin installed. One already open is
// left as it is, so the call may come twice
export async function openInstall(page: Page): Promise<void> {
  const fold = page.getByRole('button', { name: 'Install a plugin', exact: true })
  if (await fold.count() > 0 && await fold.getAttribute('aria-expanded') !== 'true') await fold.click()
}
