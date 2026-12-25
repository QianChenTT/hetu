// What picking another notes folder does, a line each. The one source of these words: the Confirm draws them as the
// notes of its change, the trusted window under the button that picks a folder, in the Notes folder tab and in the guide.
// They stand there too since a pick applies with no Confirm while those are off
const PLUGINS = 'Plugins keep their permissions in the folder you pick. A plugin allowed to read or change all notes can do that there too, one allowed only some paths can do it at the same paths there'
const CONNECTED = 'Connected programs lose the access you gave them and have to ask again'
const OPEN_NOTES = 'Open notes are closed. Unsaved text is saved in the folder you are leaving, or kept as a draft for when you go back to it'

// picked is the folder picked now. With none there is no folder to leave and no note open. A connected
// program can hold access given before any folder was picked, which the first pick ends too
export const folderSwitchLines = (picked: string | null): string[] => (picked === null ? [PLUGINS, CONNECTED] : [PLUGINS, CONNECTED, OPEN_NOTES])

// The one line of a pick of the folder already picked, which only its Confirm says: its heading is that of a real switch
export const SAME_FOLDER = 'This folder is already picked, so your notes, plugins and connected programs stay as they are'
