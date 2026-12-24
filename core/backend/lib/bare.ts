// A table with no prototype, so a plugin id can't find Object's own members in place of an entry. It can still be
// written, as boot's state tables and the plugins manager's changes to their limits are
export function bare<T extends object>(entries: T): T {
  return Object.assign(Object.create(null), entries)
}
