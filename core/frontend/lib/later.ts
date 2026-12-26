import type { Later } from '../../api/ui-limits.ts'

// Later on the page's own timers
export const later: Later = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}

// work's answer, or null once ms passed
export async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  const { promise, resolve } = Promise.withResolvers<null>()
  const cancel = later(() => resolve(null), ms)
  return Promise.race([work, promise]).finally(cancel)
}
