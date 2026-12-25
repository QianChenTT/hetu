// What picking another notes folder does, a line each. The one source of these words: the Confirm draws them as the
// notes of its change, the trusted window under the button that picks a folder, in the Notes folder tab and in the guide.
// They stand there too since a pick applies with no Confirm while those are off
const PLUGINS = 'Plugins keep their permissions, and those now cover this folder. A plugin allowed to read or change all notes can do that here too'
const OPEN_NOTES = 'Open notes are saved in the folder you are leaving, then closed'

// picked is the folder picked now. With none there is no folder to leave, so only what holds for the new one is said
export const folderSwitchLines = (picked: string | null): string[] => (picked === null ? [PLUGINS] : [PLUGINS, OPEN_NOTES])
