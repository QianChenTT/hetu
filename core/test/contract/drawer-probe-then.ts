// What the probe's frame script does with each message of the worker's, the driven build's and the fake's alike: one
// naming a note to open then is asked of hetu as it lands
export function openThen(data: unknown, open: (path: string) => void): void {
  const then = (data as { then?: unknown } | null)?.then
  if (typeof then === 'string') open(then)
}
