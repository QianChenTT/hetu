// The word that says a state, drawn in capitals and its hue, which never stands without it: warn for what needs the
// human or a protection off, deny for what was refused or failed
export function Word({ hue, children }: { hue: 'warn' | 'deny', children: string }) {
  return <span className="state" data-status={hue}>{children}</span>
}
