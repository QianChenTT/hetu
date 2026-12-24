import { pagesOf, type SizedItem } from './fit.ts'

// The page of folded items the row +n opens shows, its number from 0 and how many there are
export type MorePage = { items: readonly SizedItem[], at: number, of: number }

// Whether the row is open and which page it shows. The page is held by an item on it, so items coming and going elsewhere
// don't turn it. Only the human turns it, or that item going, which leaves the page its number
export class MoreRow {
  private open = false
  private at = 0
  private item: string | null = null
  private pages: SizedItem[][] = []

  // A click on the skeleton's node, false for one that isn't the row's. +n opens the row on its first page or shuts it,
  // Next turns to the next page and from the last to the first
  pressed(node: string): boolean {
    if (node === 'more') {
      this.open = !this.open
      this.at = 0
      this.item = null
    } else if (node === 'more-next') {
      this.at = (this.at + 1) % Math.max(1, this.pages.length)
      this.item = this.pages[this.at]?.[0]?.key ?? null
    } else return false
    return true
  }

  // The page to draw of these folded items, null with the row shut or nothing folded
  page(folded: readonly SizedItem[], width: number): MorePage | null {
    if (!this.open || folded.length === 0) return null
    this.pages = pagesOf(folded, width)
    const held = this.pages.findIndex(items => items.some(item => item.key === this.item))
    this.at = held === -1 ? Math.min(this.at, this.pages.length - 1) : held
    const items = this.pages[this.at] ?? []
    if (held === -1) this.item = items[0]?.key ?? null
    return { items, at: this.at, of: this.pages.length }
  }
}
