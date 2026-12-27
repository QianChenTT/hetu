// A page as TreeView draws into one: elements with children, focus and a list's scroll, and no layout. What needs a real
// page is end to end

export class FakeElement {
  readonly localName: string
  parentElement: FakeElement | null = null
  readonly children: FakeElement[] = []
  readonly dataset: Record<string, string> = {}
  readonly classList = { add() {}, remove() {}, toggle() {} }
  className = ''
  textContent = ''
  value = ''
  scrollTop = 0
  clientHeight = 0
  private readonly page: FakePage
  private readonly styles = new Map<string, string>()
  readonly style = {
    setProperty: (name: string, value: string) => void this.styles.set(name, value),
    getPropertyValue: (name: string) => this.styles.get(name) ?? '',
    removeProperty: (name: string) => void this.styles.delete(name),
  }

  constructor(page: FakePage, name: string) {
    this.page = page
    this.localName = name
  }

  get firstElementChild(): FakeElement | null {
    return this.children[0] ?? null
  }

  get nextElementSibling(): FakeElement | null {
    const beside = this.parentElement?.children ?? []
    return beside[beside.indexOf(this) + 1] ?? null
  }

  get isConnected(): boolean {
    return this.page.body.contains(this)
  }

  contains(at: FakeElement | null): boolean {
    for (let up = at; up !== null; up = up.parentElement) if (up === this) return true
    return false
  }

  append(...added: FakeElement[]): void {
    for (const each of added) this.insertBefore(each, null)
  }

  insertBefore(added: FakeElement, before: FakeElement | null): void {
    added.remove()
    this.children.splice(before === null ? this.children.length : this.children.indexOf(before), 0, added)
    added.parentElement = this
  }

  // Taken out with focus in it, focus falls to the body, as in a page
  remove(): void {
    if (this.parentElement === null) return
    if (this.contains(this.page.activeElement)) this.page.activeElement = this.page.body
    this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1)
    this.parentElement = null
  }

  focus(): void {
    this.page.activeElement = this
  }

  addEventListener(): void {}
  removeAttribute(): void {}
}

export class FakePage {
  readonly body = new FakeElement(this, 'body')
  activeElement: FakeElement = this.body

  createElement(name: string): FakeElement {
    return new FakeElement(this, name)
  }
}
