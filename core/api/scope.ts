import * as z from 'zod'
import { isDotName, withoutIgnorable } from './names.ts'
import { MAX_SCOPE_LENGTH, pathProblem, segmentsProblem } from './paths.ts'

// Where they always were for the matcher's other callers. names.ts and paths.ts hold them apart from zod
export { isDotName, MAX_SCOPE_LENGTH, pathProblem, withoutIgnorable }

const STAR = 0x2a
const DOT = 0x2e
// Glob syntax in other matchers, refused so a scope can't read one way on the approval screen and another in the gate
const notInScope = /[\\:?[\]{}()!#]/u
// Control characters and the bidi embeddings, overrides and isolates, which could hide text on the approval screen or
// show it there in another order. Zero-width characters and the line separators are left to the screens, which show
// them (#74)
const hiding = /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u

// Whether text holds a character that could hide on the approval screen. A function, so code sharing the process
// can't recompile the pattern
export function hidesOnScreen(text: string): boolean {
  return hiding.test(text)
}

// Why a scope is outside the grammar, or null for one inside. Segments split on /, a * matches within one segment and
// ** is a whole segment that matches any number of segments. Nothing else is syntax, every other character is literal
export function scopeProblem(scope: string): string | null {
  if (typeof scope !== 'string' || scope === '') return 'empty'
  if (scope.length > MAX_SCOPE_LENGTH) return `longer than ${MAX_SCOPE_LENGTH} characters`
  if (!scope.isWellFormed()) return 'a lone surrogate'
  if (notInScope.test(scope) || hidesOnScreen(scope)) return 'a character outside the grammar'
  // Grants are NFC and paths are compared as they are, never normalised on one side only
  if (scope.normalize('NFC') !== scope) return 'not NFC'
  const segments = segmentsProblem(scope)
  if (segments !== null) return segments
  for (const segment of scope.split('/')) {
    if (segment.includes('**') && segment !== '**') return '** inside a segment'
    // Windows drops them, so the name shown wouldn't be the name on disk
    if (segment.endsWith('.') || segment.endsWith(' ')) return 'a trailing dot or space'
  }
  return null
}

// Whether two code units are the same ASCII letter in either case. Only the .git check asks it, which folds so a deny
// holds on a volume that ignores case. Grants never fold: they match the disk's own case, so a grant spelled unlike the
// disk refuses and never reaches more. JavaScript's own case mapping folds the Kelvin sign into k and ß into ss, names
// NTFS keeps apart, so nothing here uses it
function sameLetter(a: number, b: number): boolean {
  if (a === b) return true
  if ((a ^ b) !== 0x20) return false
  const lower = a | 0x20
  return lower >= 0x61 && lower <= 0x7a
}

// Whether a segment names .git on some volume: any ASCII case, with what HFS+ skips taken out. The matcher and the
// canonicaliser both ask this one check
export function isGitName(segment: string): boolean {
  const name = withoutIgnorable(segment)
  return name.length === 4 && [...'.git'].every((char, i) => sameLetter(name.charCodeAt(i), char.charCodeAt(0)))
}

// One path segment against one scope segment. A * matches any run of characters but never a leading dot. Greedy with
// a return to the last *, so the cost stays within the product of the two lengths, no regex and no recursion
function segmentMatches(pattern: string, segment: string): boolean {
  if (pattern.charCodeAt(0) === STAR && segment.charCodeAt(0) === DOT) return false
  let p = 0
  let s = 0
  let star = -1
  let mark = 0
  while (s < segment.length) {
    if (p < pattern.length && pattern.charCodeAt(p) === STAR) {
      star = p++
      mark = s
    } else if (p < pattern.length && pattern.charCodeAt(p) === segment.charCodeAt(s)) {
      p++
      s++
    } else if (star !== -1) {
      p = star + 1
      s = ++mark
    } else {
      return false
    }
  }
  while (p < pattern.length && pattern.charCodeAt(p) === STAR) p++
  return p === pattern.length
}

// The same walk one level up, with ** for * and segments for characters. ** first matches nothing and takes one more
// segment each time the rest fails, never a dot segment
function segmentsMatch(patterns: string[], segments: string[]): boolean {
  let p = 0
  let s = 0
  let star = -1
  let mark = 0
  while (s < segments.length) {
    if (p < patterns.length && patterns[p] === '**') {
      star = p++
      mark = s
    } else if (p < patterns.length && segmentMatches(patterns[p], segments[s])) {
      p++
      s++
    } else if (star !== -1 && segments[mark].charCodeAt(0) !== DOT) {
      p = star + 1
      s = ++mark
    } else {
      return false
    }
  }
  while (p < patterns.length && patterns[p] === '**') p++
  return p === patterns.length
}

// Whether a path lies inside a scope. Both must be in their grammar or nothing matches. Case is exact. A path with a .git segment or any other dot segment matches no
// scope at all, a scope naming one included
export function scopeMatches(scope: string, path: string): boolean {
  if (scopeProblem(scope) !== null || pathProblem(path) !== null) return false
  const segments = path.split('/')
  if (segments.some(isGitName) || segments.some(isDotName)) return false
  return segmentsMatch(scope.split('/'), segments)
}

// Whether a path lies inside any of the scopes, each scope's grammar checked once here and not on every match, so a
// gate can compile its grants once per grants snapshot. A scope outside the grammar is left out and matches nothing.
// Answers as scopeMatches does against each scope in turn
export function compileScopes(scopes: readonly string[]): (path: string) => boolean {
  const compiled = scopes.filter(scope => scopeProblem(scope) === null).map(scope => scope.split('/'))
  return path => {
    if (compiled.length === 0 || pathProblem(path) !== null) return false
    const segments = path.split('/')
    if (segments.some(isGitName) || segments.some(isDotName)) return false
    return compiled.some(patterns => segmentsMatch(patterns, segments))
  }
}

// A scope as grants hold one, refused at write and at load when outside the grammar
export const scope = z.string().superRefine((value, ctx) => {
  const problem = scopeProblem(value)
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem })
})
