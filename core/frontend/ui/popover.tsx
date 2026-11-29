import { Popover as Box, PopoverDisclosure, PopoverProvider } from '@ariakit/react/popover'
import type { ReactNode } from 'react'
import { beside } from './ariakit.ts'
import { Inside, useLayer } from './layer.tsx'

export type PopoverProps = {
  // Its data-hetu name, its button's with -button after it
  name: string
  label: string
  button: ReactNode
  open: boolean
  onOpen: (open: boolean) => void
  children: ReactNode
}

// A button and the box it opens beside it. The page stays in use around it
export function Popover({ name, label, button, open, onOpen, children }: PopoverProps) {
  const layer = useLayer(open, () => onOpen(false))
  return (
    <PopoverProvider open={open} setOpen={onOpen}>
      <PopoverDisclosure ref={layer.setTrigger} data-hetu={`${name}-button`}>{button}</PopoverDisclosure>
      <Box {...beside} ref={layer.setContent} aria-label={label} data-hetu={name}>
        <Inside layer={layer}>{children}</Inside>
      </Box>
    </PopoverProvider>
  )
}
