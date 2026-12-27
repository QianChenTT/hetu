import { bindingKey } from './keys.ts'

// The browser keeps one undo list for the whole page. Its Undo takes back what was typed last anywhere, in a note or
// another plugin's box, even with typing left to undo where focus is, and moves focus there, so what the human types next
// lands there too. It announces each by beforeinput on what it would change, so one aimed at anything but the box or note
// focus is in is stopped here, before CodeMirror hears it
export function ownEditsOnly(page: Window): void {
  page.addEventListener('beforeinput', event => {
    if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return
    if ((event.target as Node).contains(page.document.activeElement)) return
    event.preventDefault()
    event.stopImmediatePropagation()
  }, true)
}

// Cmd+A in a text box of the page's own. Left to the menu it comes back by way of main and the page, and a letter typed
// meanwhile is added to the text it should replace
export function selectsOwnText(page: Window): void {
  page.addEventListener('keydown', event => {
    const box = event.target as HTMLInputElement
    if (event.defaultPrevented || !event.isTrusted || bindingKey(event, true) !== 'Mod-a') return
    if (box.localName !== 'input' || box.type !== 'text') return
    event.preventDefault()
    box.select()
  })
}
