// When the trusted page showed a request and let its Confirm go
import type { Page } from 'playwright'

type Marks = { shown?: number, enabled?: number }

// Put in the trusted page before its own code runs: when a request's heading first showed and when its Confirm first
// turned enabled after, each by the page's clock, so a slow machine can't make the check of the delay miss it
export function markConfirm(): void {
  if (!location.href.startsWith('hetu://trusted/')) return
  const marks: Marks = {}
  ;(window as unknown as { confirmMarks: Marks }).confirmMarks = marks
  new MutationObserver(() => {
    const request = document.querySelector('section.request')
    if (request === null || request.querySelector('h1') === null) return
    marks.shown ??= performance.now()
    const confirm = [...request.querySelectorAll('button')].find(button => button.textContent === 'Confirm')
    if (marks.enabled === undefined && confirm !== undefined && !confirm.disabled) marks.enabled = performance.now()
  }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled'] })
}

export const marksOf = (page: Page) => page.evaluate(() => ({ ...(window as unknown as { confirmMarks: Marks }).confirmMarks }))
