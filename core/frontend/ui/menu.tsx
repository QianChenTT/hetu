import { Menu as Box, MenuButton, MenuItem, MenuProvider } from '@ariakit/react/menu'
import type { ReactNode } from 'react'
import { beside } from './ariakit.ts'
import { leavingByTab, useOwnLayer } from './layer.tsx'

export type MenuChoice = { id: string, text: string, disabled?: boolean, onPick: () => void }
export type MenuProps = {
  // Its data-hetu name, its button's with -button after it
  name: string
  label: string
  button: ReactNode
  items: readonly MenuChoice[]
}

// A button and the commands it opens
export function Menu({ name, label, button, items }: MenuProps) {
  const { layer, ...opened } = useOwnLayer()
  return (
    <MenuProvider {...opened}>
      <MenuButton ref={layer.setTrigger} data-hetu={`${name}-button`}>{button}</MenuButton>
      <Box
        {...beside} hideOnHoverOutside={false} disablePointerEventsOnApproach={false}
        ref={layer.setContent} aria-label={label} data-hetu={name} onKeyDown={event => leavingByTab(event, layer)}
      >
        {items.map(item => (
          <MenuItem key={item.id} data-hetu-item={item.id} disabled={item.disabled === true} onClick={item.onPick}>{item.text}</MenuItem>
        ))}
      </Box>
    </MenuProvider>
  )
}
