// Stand-ins for Git for Windows' launcher. The strings are those of git-wrapper.c in git-for-windows/MINGW-packages: the
// folder named when it is built, or in one of before 2026 put together as it runs
export const [ucrt, mingw, older] = ['UCRT64\\bin', 'MINGW64\\bin', 'mingw%d\\bin']
export const says = 'Top-level not found: %s\n'

// A program for Windows with these strings in it, 64-bit x86 unless told otherwise
export function bytesOf(strings: readonly string[], machine = 0x8664): Buffer {
  const head = Buffer.alloc(256)
  head.write('MZ')
  head.writeUInt32LE(128, 60)
  head.write('PE\0\0', 128)
  head.writeUInt16LE(machine, 132)
  return Buffer.concat([head, ...strings.map(each => Buffer.from(`${each}\0`, 'utf16le'))])
}
