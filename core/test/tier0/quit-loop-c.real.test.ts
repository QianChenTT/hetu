import { profiles, quitLoop } from './quit-loop.ts'

quitLoop('bare', profiles.bare, false, Number(process.env.HETU_QUIT_MINUTES ?? 20))
