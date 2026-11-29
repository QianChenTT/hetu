import '../../frontend/editor/page.ts'
import { watch } from './ui-page-before.ts'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Dialog } from '../../frontend/ui/dialog.tsx'
import { Layers } from '../../frontend/ui/layer.tsx'
import { Menu } from '../../frontend/ui/menu.tsx'
import { OpenLayers } from '../../frontend/ui/open-layers.ts'
import { Popover } from '../../frontend/ui/popover.tsx'
import { Select } from '../../frontend/ui/select.tsx'
import { Tabs } from '../../frontend/ui/tabs.tsx'
import { Toggle } from '../../frontend/ui/toggle.tsx'

// The editor window's own page with one of each widget drawn over it, for the tests alone

type Shown = 'ask' | 'text' | 'kept' | 'look'
const said: string[] = []
const say = (line: string) => void said.push(line)

function host(id: string, left: string, zIndex: string): HTMLElement {
  const made = document.createElement('div')
  made.id = id
  Object.assign(made.style, { position: 'fixed', left, top: '45%', zIndex, background: 'white' })
  document.body.append(made)
  return made
}

let show: (which: Shown | null) => void = () => {}
let dropLook: () => void = () => {}

function Look({ open, onOpen }: { open: boolean, onOpen: (open: boolean) => void }) {
  const [theme, setTheme] = useState('light')
  const [starred, setStarred] = useState(false)
  return (
    <Popover name="look" label="Look" button="Look" open={open} onOpen={onOpen}>
      <Select
        name="theme" label="Theme" value={theme} options={[{ value: 'light', text: 'Light' }, { value: 'dark', text: 'Dark' }]}
        onPick={value => {
          say(`theme ${value}`)
          setTheme(value)
        }}
      />
      <Toggle name="star" label="Favorite" pressed={starred} onPress={setStarred}>{starred ? 'full' : 'empty'}</Toggle>
      <input aria-label="Claims" onKeyDown={event => event.preventDefault()} />
    </Popover>
  )
}

function Page() {
  const [shown, setShown] = useState<Shown | null>(null)
  const [look, setLook] = useState(true)
  const [tab, setTab] = useState('one')
  show = setShown
  dropLook = () => setLook(false)
  const closed = (which: Shown) => () => {
    say(`closed ${which}`)
    setShown(null)
  }
  return (
    <>
      <button type="button" data-hetu="elsewhere">Elsewhere</button>
      <button type="button" data-hetu="asks" onClick={() => setShown('ask')}>Ask</button>
      <Menu
        name="commands" label="Commands" button="Commands"
        items={[
          { id: 'go', text: 'Go', onPick: () => say('go') }, { id: 'no', text: 'No', disabled: true, onPick: () => say('no') },
          { id: 'ask', text: 'Ask first', onPick: () => setShown('ask') },
        ]}
      />
      {look ? <Look open={shown === 'look'} onOpen={open => setShown(open ? 'look' : null)} /> : null}
      <Select name="side" label="Side" value="left" options={[{ value: 'left', text: 'Left' }, { value: 'right', text: 'Right' }]} onPick={value => say(`side ${value}`)} />
      <Tabs name="kinds" label="Kinds" tabs={[{ id: 'one', text: 'One' }, { id: 'two', text: 'Two' }]} picked={tab} onPick={setTab}>{`shows ${tab}`}</Tabs>
      <Dialog name="ask" label="Sure" open={shown === 'ask'} onClose={closed('ask')}><button type="button">Yes</button></Dialog>
      <Dialog name="text" label="Text" modal={false} open={shown === 'text'} onClose={closed('text')}><button type="button">Close</button></Dialog>
      <Dialog name="kept" label="Kept" modal={false} keepsOnOutsidePress open={shown === 'kept'} onClose={closed('kept')}><button type="button">Close</button></Dialog>
    </>
  )
}

const layers = new OpenLayers(host('ui-layer', '0px', '1001'), () => {
  say('focus back')
  document.getElementById('title')?.focus()
})
layers.start()
createRoot(host('ui-page', '30%', '1000')).render(<Layers layers={layers}><Page /></Layers>)

Object.assign(window, { uiPage: { watch, said, show: (which: Shown | null) => show(which), dropLook: () => dropLook() } })
