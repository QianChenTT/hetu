// Whether a file in the editor window's storage folder is a draft kept there. The storage writes a key to a temp file
// beside it first and renames it over, so a draft still on its way has a file under its key's name and .tmp at the end.
// hetu ended before the rename leaves only that one, which the next start clears
export const isKeptDraft = (name: string) => /^key-draft[a-z0-9_]+$/.test(name)
