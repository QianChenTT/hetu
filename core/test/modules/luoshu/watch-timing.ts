// The two times the luoshu watcher tests share, from one place. Both are facts of the code under test and no event says
// they have passed, so the tests wait them out

// The settle time the luoshu is given in these tests: a change is published once its file has been still this long. The
// waits after a change are whole multiples of it
export const SETTLE_MS = 100

// How long the tests give the watch to start once the folder is open. Nothing says when it has, and it has nothing to do
// with SETTLE_MS, which only decides when a change is published
export const WATCH_START_MS = 200
