// The notes folder the fake luoshu starts from: a few dozen notes two to three folders deep, with CJK, emoji and spaces in
// names, one long note, frontmatter, wikilinks, footnotes, callouts, tasks, a table and an image link. Made up for the
// bench, none of it a real person's notes

const home = `---
title: Home
tags: [index, bench]
created: 2026-11-30
aliases:
  - Start
---

# Home

Welcome to the **bench notes**. This one has [[Projects/Alpha/Plan|the plan]], a [[学习/笔记/并发编程]] link, a [[🌱 Garden/Seedlings]] link and a [markdown link](Reference/Long%20note.md).

> [!note] A callout
> Remember to water the plants.

> [!warning]- Folded warning
> Back up the notes folder.

## Tasks

- [ ] Write the *bench* README
- [x] Seed the notes folder
- [ ] Try the **table** below
  - [ ] a nested task

## A table

| Plugin | Frame | State |
| --- | :---: | ---: |
| alpha | yes | on |
| beta | yes | on |
| gamma | no | off |

## An image

![The diagram](assets/diagram.png)

Footnotes work too[^one] and so do named ones[^second].

[^one]: The first footnote, with a [[Projects/Beta/Ideas]] link.
[^second]: The second footnote
    runs over two lines.
`

const plan = `---
title: Alpha plan
status: active
---

# Alpha plan

See [[Home]] and [[Projects/Alpha/Notes/Standup 2026-11-30]].

## Milestones

1. Draft the API[^api]
2. Review with the team
3. Ship

- [x] Kickoff
- [ ] Draft the API
- [ ] Review

[^api]: The API is described in [[Projects/Alpha/Spec]].
`

const cjk = `# 并发编程

线程、锁和内存模型。参见 [[Home]] 和 [[学习/笔记/操作系统]]。

## 要点

- 互斥锁保护共享数据
- 条件变量等待某个条件
- [ ] 复习死锁的四个必要条件
- [x] 读完第三章

| 概念 | 说明 |
| --- | --- |
| 竞态 | 结果取决于调度顺序 |
| 死锁 | 互相等待对方释放 |

日本語のメモもここに置く。한국어도 있다。
`

const garden = `# 🌱 Seedlings

Emoji in the folder name and in the text 🌿🍅🥕.

- [ ] water the tomatoes 🍅
- [x] plant the carrots 🥕

![[assets/diagram.png]]

Back to [[Home]].
`

function filler(topic: string, lines: number): string {
  const out: string[] = [`# ${topic}`, '']
  for (let i = 1; i <= lines; i++) {
    if (i % 40 === 1) out.push('', `## Section ${Math.ceil(i / 40)}`, '')
    out.push(`Line ${i} of ${topic}: the quick brown fox jumps over the lazy dog, then reads [[Home]] and **bolds** a word or \`codes\` one[^${(i % 5) + 1}].`)
    if (i % 10 === 0) out.push('', `- [ ] follow up on item ${i}`, '')
  }
  out.push('')
  for (let n = 1; n <= 5; n++) out.push(`[^${n}]: Footnote ${n} of ${topic}.`)
  out.push('')
  return out.join('\n')
}

function small(title: string, body = 'A short note made for the bench.'): string {
  return `# ${title}\n\n${body}\n\nBack to [[Home]].\n`
}

export function seedNotes(): Map<string, string> {
  const notes = new Map<string, string>()
  const put = (path: string, text: string) => void notes.set(path, text)

  put('Home.md', home)
  put('Projects/Alpha/Plan.md', plan)
  put('Projects/Alpha/Spec.md', small('Alpha spec', 'The spec. See [[Projects/Alpha/Plan]].'))
  put('Projects/Alpha/Notes/Standup 2026-11-30.md', small('Standup 2026-11-30', '- [ ] unblock the review\n- [x] merge the fix'))
  put('Projects/Alpha/Notes/Standup 2026-12-01.md', small('Standup 2026-12-01'))
  put('Projects/Alpha/Notes/Retro.md', small('Retro', '> [!tip] What went well\n> Everything'))
  put('Projects/Beta/Ideas.md', small('Beta ideas', '- [ ] an idea\n- [ ] another idea'))
  put('Projects/Beta/Risks.md', small('Beta risks'))
  put('Projects/Beta/Design/Overview.md', small('Beta overview'))
  put('Projects/Beta/Design/Wire format.md', small('Wire format', '| field | type |\n| --- | --- |\n| id | int |\n| name | text |'))
  put('Reference/Long note.md', filler('Long note', 600))
  put('Reference/Cheatsheet.md', small('Cheatsheet', '`ls -la` lists files\n\n```sh\ngit status\n```'))
  put('Reference/Glossary.md', small('Glossary'))
  put('Reference/Links/Reading list.md', small('Reading list', '- [[Reading list/Books/Space name]]'))
  put('Reading list/Books/Space name.md', small('A name with spaces', 'The path has spaces in two folders and the file.'))
  put('Reading list/Books/Another book.md', small('Another book'))
  put('Reading list/Articles/Paper one.md', small('Paper one'))
  put('Journal/2026/11/2026-11-29.md', small('2026-11-29', 'Quiet day.'))
  put('Journal/2026/11/2026-11-30.md', small('2026-11-30', '- [x] walk\n- [ ] read'))
  put('Journal/2026/12/2026-12-01.md', small('2026-12-01', 'See [[Projects/Alpha/Plan]].'))
  put('Journal/2026/12/2026-12-02.md', small('2026-12-02'))
  for (const day of ['03', '04', '05', '06', '07']) put(`Journal/2026/12/2026-12-${day}.md`, small(`2026-12-${day}`))
  // Names the window has to carry: very long, right to left, and one with a control character, which no state showed before
  put('Meta/A very long name that keeps going past what a tab can hold, so its end is what tells it apart.md', small('Long name'))
  put('Meta/ملاحظات الاجتماع.md', small('ملاحظات الاجتماع', 'A right to left name.'))
  put('Meta/tab\u202ename.md', small('Control character', 'The name holds a right to left override.'))
  put('学习/笔记/并发编程.md', cjk)
  put('学习/笔记/操作系统.md', small('操作系统', '进程、线程、内存管理。参见 [[学习/笔记/并发编程]]'))
  put('学习/笔记/网络.md', small('网络', 'TCP 三次握手。'))
  put('学习/计划/本周.md', small('本周计划', '- [ ] 复习\n- [ ] 练习'))
  put('🌱 Garden/Seedlings.md', garden)
  put('🌱 Garden/Herbs 🌿.md', small('Herbs 🌿'))
  put('🌱 Garden/Tomatoes 🍅.md', small('Tomatoes 🍅'))
  put('Archive/2024/Old note.md', small('Old note'))
  put('Archive/2024/Q1/Summary.md', small('Q1 summary'))
  put('Archive/2025/Q3/Summary.md', small('Q3 summary'))
  put('Archive/2025/Q4/Summary.md', small('Q4 summary'))
  put('Inbox/Quick capture.md', small('Quick capture', 'Something to file later.'))
  put('Inbox/Untitled.md', '')
  put('Templates/Daily.md', '---\ndate: {{date}}\n---\n\n# {{date}}\n\n- [ ] \n')
  put('Templates/Meeting.md', small('Meeting', 'Attendees:\n\nAgenda:\n\nNotes:'))
  put('Meta/Frontmatter only.md', '---\ntitle: Only frontmatter\ntags: [a, b]\n---\n')
  put('Meta/Many footnotes.md', filler('Many footnotes', 30))
  put('Meta/Broken table.md', '| a | b |\n| --- |\n| 1 | 2 | 3 |\n')
  put('assets/diagram.png', '')
  put('assets/photo.jpg', '')
  put('Projects/Alpha/Notes/Diagram.svg', '')
  return notes
}

// Paths that are files but not notes: the luoshu lists them, a read of one is refused as not text
