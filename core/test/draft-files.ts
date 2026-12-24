// The files of drafts in the editor window's storage folder. The storage writes a key to a temp file beside it first and
// renames it over, so a draft on its way has a file under its key's name with .tmp at the end. hetu ended before the
// rename keeps no more of it than that file, which the next start clears

// A draft kept, which a wait for one to be there asks
export const isKeptDraft = (name: string) => /^key-draft[a-z0-9_]+$/.test(name)
// A draft kept or on its way, which a check that none is there asks
export const isAnyDraft = (name: string) => name.startsWith('key-draft')
