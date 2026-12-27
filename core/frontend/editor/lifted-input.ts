// The input a shortcut leads to, lifted over everything else its plugin draws in that view while hetu's focus is in it
// (D-930). A cover of any shape lies under it, and a see-through box, a transition or a look the plugin gives it on focus
// can't fade it or hetu's ring, so there is no list of ways to hide it to keep. That holds with no box around it stacking
// by itself, which z-index and opacity are kept from and a transform or position sticky is refused for. What still
// hides it is its size, its place, a clip and visibility, which liftAndSee() measures anew each time

const VIEW = 'hetu-shortcut-view'
const AROUND = 'hetu-shortcut-around'
const INPUT = 'hetu-shortcut-input'
const UNPLACED = 'hetu-shortcut-unplaced'

// The least of an input that can be read as one, in pixels
const MIN_WIDTH = 40
const MIN_HEIGHT = 12

export class LiftedInput {
  private marked: HTMLElement[] = []

  // Lifts the input in the view's root and answers whether the human really sees it, hetu's ring with it
  liftAndSee(input: HTMLElement, root: HTMLElement): boolean {
    const around: HTMLElement[] = []
    for (let at = input.parentElement; at !== null && at !== root; at = at.parentElement) around.push(at)
    this.lower()
    this.marked = [root, input, ...around]
    root.classList.add(VIEW)
    input.classList.add(INPUT)
    for (const each of around) each.classList.add(AROUND)
    // Only a placed element stacks by its z-index
    if (getComputedStyle(input).position === 'static') input.classList.add(UNPLACED)
    return shows(input, around)
  }

  // Everything as its plugin draws it again
  lower(): void {
    for (const each of this.marked) each.classList.remove(VIEW, AROUND, INPUT, UNPLACED)
    this.marked = []
  }
}

// Whether a lifted input is drawn, big enough and in no clip that hides it or the ring along its edges. A clip is never
// hollow, so with these points seen everything between them is. One edge may be cut, as an input as wide as its box
// often is by its own border
function shows(input: HTMLElement, around: readonly HTMLElement[]): boolean {
  if (!input.checkVisibility({ visibilityProperty: true })) return false
  const stacks = (each: HTMLElement) => {
    const { transform, position } = getComputedStyle(each)
    return transform !== 'none' || position === 'sticky'
  }
  if (around.some(stacks)) return false
  const { left, top, width, height } = input.getBoundingClientRect()
  if (width < MIN_WIDTH || height < MIN_HEIGHT) return false
  const seen = (x: number, y: number) => document.elementFromPoint(left + x, top + y) === input
  const inside = [0.1, 0.5, 0.9].every(x => [0.25, 0.75].every(y => seen(width * x, height * y)))
  const edges = [seen(width / 2, 1), seen(width / 2, height - 1), seen(1, height / 2), seen(width - 1, height / 2)]
  return inside && edges.filter(Boolean).length >= 3
}
