import { Dialog as Box, DialogProvider } from '@ariakit/react/dialog'
import type { ReactNode } from 'react'
import { held } from './ariakit.ts'
import { Inside, useLayer } from './layer.tsx'

export type DialogProps = {
  // Its data-hetu name
  name: string
  label: string
  open: boolean
  onClose: () => void
  // Off leaves the rest of the window in use
  modal?: boolean
  // Left open by a press outside of it
  stays?: boolean
  children: ReactNode
}

// A box of its own, opened from anywhere
export function Dialog({ name, label, open, onClose, modal = true, stays = false, children }: DialogProps) {
  const layer = useLayer(open, onClose, stays)
  const closing = (next: boolean) => {
    if (!next) onClose()
  }
  return (
    <DialogProvider open={open} setOpen={closing}>
      <Box {...held} modal={modal} ref={layer.setContent} aria-label={label} data-hetu={name}>
        <Inside layer={layer}>{children}</Inside>
      </Box>
    </DialogProvider>
  )
}
