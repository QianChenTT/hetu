// A native button acts on Enter as it goes down, before main heard the release that counts as the press. So Enter acts
// here on its release, on the button it went down on. Drawn anew meanwhile, that button is gone and nothing acts, so
// Enter down on one request never acts on the next
export class EnterOnRelease<B> {
  private on: B | null = null

  // Whether the button's own answer to the key is held back. A repeat acts on nothing
  down(key: string, repeat: boolean, button: B | null): boolean {
    if (key !== 'Enter') return false
    if (!repeat) this.on = button
    return button !== null
  }

  // The button the release acts on, null for none
  up(key: string, button: B | null): B | null {
    if (key !== 'Enter') return null
    const on = this.on
    this.on = null
    return on !== null && on === button ? on : null
  }

  // The window lost focus, so the release may go elsewhere
  blurred(): void {
    this.on = null
  }
}
