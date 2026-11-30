import { ComboboxItem, ComboboxPopover, ComboboxProvider, ComboboxSelect } from '@ariakit/react/combobox'
import { beside } from './ariakit.ts'
import { leavingByTab, useOwnLayer } from './layer.tsx'

export type SelectProps = {
  // Its data-hetu name, its button's with -button after it
  name: string
  label: string
  value: string
  options: readonly { value: string, text: string }[]
  onPick: (value: string) => void
}

// A button showing the value picked and the list it opens. The human's focus moves over the options themselves
export function Select({ name, label, value, options, onPick }: SelectProps) {
  const { layer, ...opened } = useOwnLayer()
  return (
    <ComboboxProvider {...opened} selectedValue={value} setSelectedValue={onPick} virtualFocus={false}>
      <ComboboxSelect ref={layer.setTrigger} moveOnKeyDown={false} aria-label={label} data-hetu={`${name}-button`}>
        {options.find(option => option.value === value)?.text ?? ''}
      </ComboboxSelect>
      <ComboboxPopover
        {...beside} ref={layer.setContent} aria-label={label} data-hetu={name}
        onKeyDown={event => leavingByTab(event, layer)}
      >
        {options.map(option => <ComboboxItem key={option.value} value={option.value} data-hetu-item={option.value}>{option.text}</ComboboxItem>)}
      </ComboboxPopover>
    </ComboboxProvider>
  )
}
