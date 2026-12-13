import { exposeWindowBridge } from '../preload/window-bridge.ts'

// The trusted window's preload: the bridge alone, with nothing listened for, since main sends this window none of the
// editor's channels and hears none of its words
exposeWindowBridge()
