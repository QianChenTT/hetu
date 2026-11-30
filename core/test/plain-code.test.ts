import { parse } from 'acorn'
import { describe, expect, it } from 'vitest'
import { plainCode, withoutJsx } from './plain-code.ts'

// The rewrite the checks parse a .tsx file through

// The same length and the same line breaks, so each offset and line is the source's
const placed = (text: string, source: string) => {
  expect(text.length).toBe(source.length)
  expect([...text.matchAll(/\r?\n/g)].map(match => match.index)).toEqual([...source.matchAll(/\r?\n/g)].map(match => match.index))
}
const squeezed = (text: string) => text.replace(/\s+/g, '')

describe('a .tsx file as plain JavaScript', () => {
  it.each([
    ['<p/>', '[]'],
    ['<p>text</p>', '[,]'],
    ['<></>', '[,]'],
    ['<p>{a}{b}</p>', '[,a,b,]'],
    ['<p><b/><i>{x}</i></p>', '[,[],[,x,],]'],
    ['<Row/>', '[Row]'],
    ['<Row part="search" to="n\r\notes"/>', '[Row,"search",]'],
    ['<Row.Cell key={k}>x</Row.Cell>', '[Row.Cell,k,]'],
    ['<p a="x"b=\'y\' c>t</p>', '[,"x",\'y\',,]'],
    ['<p {...rest} a={f(1)} />', '[,...rest,f(1)]'],
    ['<p>{/* why */}{(a, b)}</p>', '[,/*why*/,(a,b),]'],
    ['<p style={{ top: 1 }}>{...list}</p>', '[,{top:1},...list,]'],
    ['<p icon=<b>{x}</b> />', '[,[,x,]]'],
    ['<p\na={1}\n>\nit\'s {"<b>"} & `x`\n</p>', '[,1,"<b>",]'],
    ['<p a="C:\\" b="two\nlines">{x}</p>', '[,,,x,]'],
    ['ok ? <A<string> a={x as T}/> : list.map(n => <b key={n}>{n}</b>)', 'ok?[A,xasT]:list.map(n=>[,n,n,])'],
    ['é + <p>é😀{x}</p>', 'é+[,x,]'],
  ])('rewrites %j', (jsx, expected) => {
    const source = `const view = ${jsx}\n`
    const text = withoutJsx(source)
    placed(text, source)
    expect(squeezed(text)).toBe(`constview=${expected}`)
    parse(plainCode('x.tsx', source), { ecmaVersion: 'latest', sourceType: 'module' })
  })

  it('keeps what runs inside at its offset and blanks the types', () => {
    const source = 'export function View({ go }: { go(id: string): void }) {\r\n  return (\r\n    <button onClick={() => go("a" as string)}>Don\'t go</button>\r\n  )\r\n}\r\n'
    const text = plainCode('x.tsx', source)
    placed(text, source)
    for (const part of ['function View', '() => go("a"']) expect(text.indexOf(part)).toBe(source.indexOf(part))
    expect(text).not.toContain('string')
    expect(text).not.toContain('Don')
    parse(text, { ecmaVersion: 'latest', sourceType: 'module' })
  })

  it('takes a .ts file\'s generics and casts as types and a .js file as it is', () => {
    expect(squeezed(plainCode('x.ts', 'const a = <T>(x: T) => x'))).toBe('consta=(x)=>x')
    expect(plainCode('x.js', 'const a = 1 < b > 2')).toBe('const a = 1 < b > 2')
  })

  it('fails on a .tsx file that does not parse', () => {
    expect(() => plainCode('x.tsx', 'const a = <p>')).toThrow()
  })
})
