// What the page was before any widget's code ran: what every prototype holds, and each refusal of its policy from here on

type Watch = { refused: string[], patched: () => string[] }
export const watch: Watch = { refused: [], patched: () => changed() }

document.addEventListener('securitypolicyviolation', event => watch.refused.push(`${event.violatedDirective} ${event.blockedURI} ${event.sample}`))

function prototypes(): Map<string, unknown> {
  const held = new Map<string, unknown>()
  for (const name of Object.getOwnPropertyNames(window)) {
    const made = Object.getOwnPropertyDescriptor(window, name)?.value as { prototype?: unknown } | undefined
    if (typeof made !== 'function' || typeof made.prototype !== 'object' || made.prototype === null) continue
    for (const [key, described] of Object.entries(Object.getOwnPropertyDescriptors(made.prototype))) {
      for (const part of ['value', 'get', 'set'] as const) held.set(`${name}.${key}.${part}`, described[part])
    }
  }
  return held
}

const before = prototypes()

function changed(): string[] {
  const now = prototypes()
  return [...new Set([...before.keys(), ...now.keys()])].filter(key => before.get(key) !== now.get(key))
}
