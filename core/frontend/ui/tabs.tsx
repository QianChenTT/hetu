import { Tab, TabList, TabPanel, TabProvider } from '@ariakit/react/tab'
import { type ReactNode, useId } from 'react'

export type TabsProps = {
  // Its data-hetu name, its panel's with -panel after it
  name: string
  label: string
  tabs: readonly { id: string, text: string }[]
  picked: string
  onPick: (id: string) => void
  vertical?: boolean
  // What the picked tab shows, left out where the page places it itself
  children?: ReactNode
}

// The arrows move among the tabs and pick as they move
export function Tabs({ name, label, tabs, picked, onPick, vertical = false, children }: TabsProps) {
  const own = `${useId()}-`
  const pick = (id: string | null | undefined) => {
    const found = tabs.find(tab => own + tab.id === id)
    if (found !== undefined && found.id !== picked) onPick(found.id)
  }
  return (
    <TabProvider selectedId={own + picked} setSelectedId={pick} orientation={vertical ? 'vertical' : 'horizontal'}>
      <TabList aria-label={label} data-hetu={name}>
        {tabs.map(tab => <Tab key={tab.id} id={own + tab.id} data-hetu-item={tab.id}>{tab.text}</Tab>)}
      </TabList>
      {children === undefined ? null : <TabPanel tabId={own + picked} data-hetu={`${name}-panel`}>{children}</TabPanel>}
    </TabProvider>
  )
}
