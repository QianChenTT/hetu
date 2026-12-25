import { profiles, quitLoop } from './quit-loop.ts'

quitLoop('shipped', profiles.shipped, true, Number(process.env.HETU_QUIT_MINUTES ?? 20))
