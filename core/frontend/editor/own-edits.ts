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
