import type { ReactNode } from 'react'

// grey marks it and held.ts holds its act back, so the focus it has stays. name is its data-key, label what a screen
// reader reads in place of its text, why the id of the words it reads after it and current the step drawn. asks is
// for one that opens a dialog, drawn with a … in its brackets
type ButtonProps = { act: () => void, grey: boolean, disabled?: boolean, name?: string, label?: string, why?: string, current?: boolean, asks?: boolean, children: ReactNode }
export function Button({ act, grey, disabled, name, label, why, current, asks, children }: ButtonProps) {
  return (
    <button type="button" data-key={name} aria-label={label} aria-describedby={why} aria-current={current ? 'step' : undefined} disabled={disabled} aria-disabled={grey || undefined} aria-haspopup={asks ? 'dialog' : undefined} onClick={act}>
      {children}
    </button>
  )
}
