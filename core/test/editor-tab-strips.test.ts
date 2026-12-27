// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { tabLabels } from '../frontend/editor/tab-name.ts'
import { drawTitle, type Tab, TabStrips } from '../frontend/editor/tab-strips.ts'
import { OpenLayers } from '../frontend/ui/open-layers.ts'

// A strip laid in a page with no canvas, so a cell is 7 px

const box = { left: 0, top: 0, width: 800, height: 24 }

function strip(paths: readonly string[]) {
  const labels = [...tabLabels(new Map(paths.map((path, at) => [`n${at}`, { path, unsaved: false, gone: false }]))).values()]
  const element = document.createElement('div')
  const tabs: Tab[] = labels.map((note, at) => {
    const title = document.createElement('div')
    title.dataset.of = `n${at}`
    element.append(title)
    drawTitle(title, { kind: 'note', note })
    return { id: `t${at}`, element: title, title: { kind: 'note', note }, at: box, current: at === 0, pick: () => {} }
  })
  return { element, tabs, strips: new TabStrips(new OpenLayers(() => {}), () => {}) }
}

const drawnNames = (tabs: readonly Tab[]) => tabs.filter(tab => !tab.element.hidden).map(tab => tab.element.querySelector('.tab-name')!.textContent)

describe('a strip of 100 note tabs', () => {
  it('works out no name again as it is laid after an edit', () => {
    const made = strip(Array.from({ length: 100 }, (_, at) => `note ${at}.md`))
    made.strips.lay(made.element, made.tabs, box)
    const segmented = vi.spyOn(Intl.Segmenter.prototype, 'segment')
    made.strips.lay(made.element, made.tabs, box)
    expect(segmented).not.toHaveBeenCalled()
    segmented.mockRestore()
  })
})

describe('a tab with a folder', () => {
  const paths = ['Meeting notes for client/Plan of the quarter.md', 'Another long folder name/Plan of the quarter.md']

  it('cuts no name while the folder still has room to give', () => {
    const made = strip(paths)
    // Room for both names whole and for a part of each folder
    made.strips.lay(made.element, made.tabs, { ...box, width: 500 })
    expect(drawnNames(made.tabs)).toEqual(['Plan of the quarter', 'Plan of the quarter'])
  })

  it('keeps 12 cells of the name at its least width', () => {
    const made = strip(paths)
    // Both tabs at their least: the folder at 4 cells, the name at 12
    made.strips.lay(made.element, made.tabs, { ...box, width: 356 })
    for (const name of drawnNames(made.tabs)) expect([...name!].length).toBe(12)
  })
})
