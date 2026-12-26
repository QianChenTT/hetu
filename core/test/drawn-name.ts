// What a note's tab may draw of its path: the file name whole, or cut by … with its end kept. So a tab that draws nothing,
// or another note's name, is told from one that draws its own

import { fileOf } from '../frontend/editor/tab-name.ts'

const escaped = (char: string) => char.replace(/[$()*+.?[\\\]^{|}]/g, '\\$&')

export function namePattern(notePath: string): RegExp {
  const chars = [...fileOf(notePath)].map(escaped)
  // Every end of the name that holds its last character
  const end = chars.slice(0, -1).reduce((held, char) => `(?:${held}${char})?`, '') + (chars.at(-1) ?? '')
  return new RegExp(`^(?:${chars.join('')}|.*…${end})$`, 'u')
}
