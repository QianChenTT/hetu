import type { ReactNode } from 'react'

// grey marks it and held.ts holds its act back, so the focus it has stays. name is its data-key and current the step drawn
type ButtonProps = { act: () => void, grey: boolean, disabled?: boolean, name?: string, current?: boolean, children: ReactNode }
export function Button({ act, grey, disabled, name, current, children }: ButtonProps) {
  return (
    <button type="button" data-key={name} aria-current={current ? 'step' : undefined} disabled={disabled} aria-disabled={grey || undefined} onClick={act}>
      {children}
    </button>
  )
}
