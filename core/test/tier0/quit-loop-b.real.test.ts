import { quitLoop } from './quit-loop.ts'

quitLoop('drawer', { name: 'drawer', plugins: ['file-explorer'] }, false, Number(process.env.HETU_QUIT_MINUTES ?? 20))
