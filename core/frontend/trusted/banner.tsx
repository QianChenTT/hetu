import type { ReactNode } from 'react'
import { Act } from './drawing.tsx'
import { Word } from './word.tsx'

// A line that stands as long as it is true: its word in its hue, what is so and one way to it. Never a popup
export function Banner({ word, hue, action, act, children }: { word: string, hue: 'warn' | 'deny', action?: string, act?: () => void, children: ReactNode }) {
  return (
    <p className="banner">
      <Word hue={hue}>{word}</Word>
      {' '}
      <span>{children}</span>
      {action !== undefined && act !== undefined && <Act act={act}>{action}</Act>}
    </p>
  )
}
