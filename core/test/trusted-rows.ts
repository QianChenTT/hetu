import type { Locator, Page } from 'playwright'

// Where the trusted window's tests find a row and a switch, so a change to how they are drawn is one edit. key is
// `<from>:<id>` as the page's rowKeyOf makes it, for example folder:reader or core:gate
export const rowOf = (scope: Page | Locator, key: string): Locator => scope.locator(`section.entry[data-row="${key}"]`)

// A switch is a button with role switch and its name in aria-label
export const switchOf = (scope: Page | Locator, name: string): Locator => scope.getByRole('switch', { name, exact: true })
