import { Dialog as Box, DialogProvider } from '@ariakit/react/dialog'
import type { CSSProperties, ReactNode, RefObject } from 'react'
import { held } from './ariakit.ts'
import { Inside, useLayer } from './layer.tsx'

// A modal one takes the rest of the window out of use, so a press outside always closes it
type Modality = { modal?: true, keepsOnOutsidePress?: false } | {
  // Off leaves the rest of the window in use
  modal: false
  // Left open by a press outside of it
  keepsOnOutsidePress?: boolean
}

export type DialogProps = Modality & {
  // Its data-hetu name
  name: string
  id?: string
  label: string
  open: boolean
  onClose: () => void
  // Where the page places it
  style?: CSSProperties
  // The button that opens and closes it, a press on which is the button's alone
  button?: RefObject<HTMLElement | null>
  // Where focus goes as it opens, its first control or the box itself, and once it closed, what opened it or the
  // page's own place
  focus?: 'control' | 'box'
  returnFocus?: 'opener' | 'page'
  children: ReactNode
}

// A box of its own, opened from anywhere
export function Dialog({ name, id, label, open, onClose, modal = true, keepsOnOutsidePress, style, button, focus = 'control', returnFocus, children }: DialogProps) {
  const layer = useLayer(open, onClose, { keepsOnOutsidePress, button, returnFocus })
  const closing = (next: boolean) => {
    if (!next) onClose()
  }
  const focusing = () => {
    if (focus === 'box') layer.content?.focus({ preventScroll: true })
    return focus === 'control'
  }
  return (
    <DialogProvider open={open} setOpen={closing}>
      {/* Gone as it closes, where Ariakit would keep it for a closing animation's frames */}
      {open && (
        <Box {...held} id={id} modal={modal} style={style} ref={layer.setContent} autoFocusOnShow={focusing} aria-label={label} data-hetu={name}>
          <Inside layer={layer}>{children}</Inside>
        </Box>
      )}
    </DialogProvider>
  )
}
