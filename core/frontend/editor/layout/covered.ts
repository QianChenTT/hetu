import type { Arrangement, Column } from './arrange.ts'

// What the view shown last took the place of, put back when that view closes: the view its column showed and whether the
// bottom panel was open. So a view opened by its shortcut and closed again leaves the window as it was
export class Covered {
  private last: { key: string, column: Column, active: string | null, bottomOpen: boolean } | null = null

  // The arrangement with the view in front in its column
  show(arrangement: Arrangement, key: string, column: Column): Arrangement {
    const { active, bottom } = arrangement
    if (active[column] !== key) this.last = { key, column, active: active[column], bottomOpen: bottom.open }
    return { ...arrangement, active: { ...active, [column]: key }, bottom: { ...bottom, open: column === 'bottom' || bottom.open } }
  }

  // The arrangement once the view closed. A column showing another view by now stays as it is
  putBack(arrangement: Arrangement, key: string): Arrangement {
    const { last } = this
    this.last = null
    if (last?.key !== key || arrangement.active[last.column] !== key) return arrangement
    const { active, bottom } = arrangement
    return { ...arrangement, active: { ...active, [last.column]: last.active }, bottom: { ...bottom, open: last.column === 'bottom' ? last.bottomOpen : bottom.open } }
  }
}
