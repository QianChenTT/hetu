import type { Later } from '../../api/ui-limits.ts'

// Later on the page's own timers
export const later: Later = (run, ms) => {
  const timer = setTimeout(run, ms)
  return () => clearTimeout(timer)
}
