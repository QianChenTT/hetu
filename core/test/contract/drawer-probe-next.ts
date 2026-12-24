// What the probe's frame script does with each message of the worker's, the driven build's and the fake's alike: one
// naming a note to open next is asked of hetu as it lands
export function openNext(data: unknown, open: (path: string) => void): void {
  const next = (data as { next?: unknown } | null)?.next
  if (typeof next === 'string') open(next)
}
