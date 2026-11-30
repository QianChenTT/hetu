import type { ReactNode } from 'react'

export type ToggleProps = {
  // Its data-hetu name
  name: string
  // What it is called whatever it shows
  label: string
  pressed: boolean
  onPress: (pressed: boolean) => void
  children: ReactNode
}

// A button that is on or off. Written here since Ariakit's checkbox answers as a checkbox
export function Toggle({ name, label, pressed, onPress, children }: ToggleProps) {
  return <button type="button" aria-label={label} aria-pressed={pressed} data-hetu={name} onClick={() => onPress(!pressed)}>{children}</button>
}
