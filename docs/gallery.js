// The gallery: the working screen, the two colors, the categories and the search. No library
// A state held still: each rule of hetu.css that waits for the pointer or the focus also answers to a class, so the page
// shows the sheet's own states and no copy of them
const HELD = [[/\.field:has\(:focus-visible\)/g, '.field.is-ring'], [/\.field:focus-within/g, '.field.is-ring'], [/:focus-visible/g, '.is-focus'], [/:hover/g, '.is-hover'], [/:active/g, '.is-press']]
function hold(rules) {
  for (let i = rules.cssRules.length - 1; i >= 0; i--) {
    const rule = rules.cssRules[i]
    if (rule.selectorText === undefined) { if (rule.cssRules) hold(rule); continue }
    const still = HELD.reduce((s, [from, to]) => s.replace(from, to), rule.selectorText)
    if (still !== rule.selectorText) rules.insertRule(still + ' {' + rule.style.cssText + '}', i + 1)
  }
}
hold([...document.styleSheets].find(s => s.href?.endsWith('/hetu.css')))

const $ = id => document.getElementById(id), root = document.documentElement
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]))
let NOTES = [
  { n: 'Threat model.md', t: '2m', by: 'agent', raw: '# Threat model\n\nAgents are treated as ==untrusted writers==. Every write becomes a [commit](commits.md), and `notes.read` is checked each time.\n\n## Assumptions\n\n> A plugin is assumed hostile until proven otherwise.\n\n- [x] rate every grant\n- [ ] write the Confirm words\n\n| who | reads | writes |\n|---|---|---|\n| search | all | none |\n| claude | Inbox | Inbox |',
    h: '<h1>Threat model</h1><p class="muted">edited 2m ago by claude</p><p>Agents are treated as <mark>untrusted writers</mark>. Every write becomes a <a href="#app">commit</a>, and <code>notes.read</code> is checked each time.</p><h2>Assumptions</h2><blockquote>A plugin is assumed hostile until proven otherwise.</blockquote><p>[x] rate every grant<br>[ ] write the Confirm words</p><table><tr><th>who</th><th>reads</th><th>writes</th></tr><tr><td>search</td><td>all</td><td>none</td></tr><tr><td>claude</td><td>Inbox</td><td>Inbox</td></tr></table>' },
  { n: 'Reading list for the fall term.md', t: '1h', raw: '# Reading list\n\nThree papers on sandboxing, one on consent.\n\n- [x] Capability systems\n- [ ] Confused deputies', h: '<h1>Reading list</h1><p class="muted">edited 1h ago by you</p><p>Three papers on sandboxing, one on consent.</p><p>[x] Capability systems<br>[ ] Confused deputies</p>' },
  { n: '中文菜谱.md', t: '3d', raw: '# 中文菜谱\n\n番茄炒蛋: 三个鸡蛋, 两个番茄.', h: '<h1>中文菜谱</h1><p class="muted">edited 3d ago by you</p><p>番茄炒蛋: 三个鸡蛋, 两个番茄.</p>' },
  { n: 'a-very-long-name-that-no-pane-can-ever-show-whole.md', t: '5d', by: 'plugin', raw: '# Long names\n\nThe name is cut in the list. The pane\'s foot line shows it whole.', h: '<h1>Long names</h1><p class="muted">edited 5d ago by tag-sync</p><p>The name is cut in the list. The pane\'s foot line shows it whole.</p>' },
  { n: 'Ideas.md', t: '6d', raw: '# Ideas\n\nA page that shows who wrote each line.', h: '<h1>Ideas</h1><p class="muted">edited 6d ago by you</p><p>A page that shows who wrote each line.</p>' },
  { n: 'Summary.md', t: '2026-11-18', by: 'agent', raw: '# Summary\n\nWritten by an agent from twelve notes.', h: '<h1>Summary</h1><p class="muted">edited 2026-11-18 by claude</p><p>Written by an agent from twelve notes.</p>' },
]
const HIST = [['17:42', 'claude', 'agent', '- It may read anything', '+ It reads what it declares'], ['17:31', 'you', '', '- Draft', '+ Assumptions'], ['16:02', 'tag-sync', 'plugin', '- tags: none', '+ tags: security'], ['09:15', 'outside hetu', '', '', '+ First line']]
let cur = 0, open = [0, 1], raw = false, left = 'files', query = '', asking = false

// one list: arrows move, the current row is the one with the focus
function list(el, rows, at, pick) {
  const had = el.contains(document.activeElement)
  el.innerHTML = rows.map((r, i) => `<li role="option" data-i="${i}" aria-selected="${i === at}" tabindex="${i === at || (at < 0 && i === 0) ? 0 : -1}">${r}</li>`).join('')
  if (had) el.querySelector('[tabindex="0"]')?.focus()
  el.onclick = e => { const li = e.target.closest('[role=option]'); if (li) { pick(+li.dataset.i); el.querySelector('[tabindex="0"]')?.focus() } }
  el.onkeydown = e => {
    const li = e.target.closest('[role=option]'); if (!li) return
    const i = +li.dataset.i, to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: rows.length - 1 }[e.key]
    if (to === undefined || to < 0 || to >= rows.length) return
    e.preventDefault(); el.querySelector(`[data-i="${to}"]`).focus(); pick(to)
  }
}
const shown = () => NOTES.map((x, i) => i).filter(i => left === 'files' || NOTES[i].n.toLowerCase().includes(query.toLowerCase()))
function drawFiles() {
  const s = shown()
  list($('files'), s.map(i => `<span class="name">${esc(NOTES[i].n)}</span>${NOTES[i].by ? `<span class="meta hint">${NOTES[i].by}</span>` : ''}<span class="meta">${NOTES[i].t}</span>`), s.indexOf(cur), i => { go(s[i]) })
  $('none').hidden = s.length > 0
}
function go(i) { cur = i; asking = false; if (!open.includes(i)) { open.push(i); if (open.length > 3) open.shift() } draw() }
function drawActs() {
  const n = NOTES[cur]
  $('acts').innerHTML = asking
    ? `<p>Delete ${esc(n.n)}? Its history stays and it can be put back</p><div class="actions"><button id="keep"><span>Keep it</span></button><button id="del"><span>Delete</span></button></div>`
    : `${n.n.length > 22 ? `<p>${esc(n.n)}</p>` : ''}<div class="actions"><button id="new"><span>New</span></button><button id="ask"${NOTES.length < 2 ? ' aria-disabled="true"' : ''}><span>Delete…</span></button></div>`
  if (asking) {
    $('keep').onclick = () => { asking = false; drawActs(); $('ask').focus() }
    $('del').onclick = () => { NOTES.splice(cur, 1); open = open.filter(i => i !== cur).map(i => i > cur ? i - 1 : i); cur = Math.min(cur, NOTES.length - 1); asking = false; if (!open.includes(cur)) open.push(cur); draw(); $('ask').focus() }
  } else {
    $('new').onclick = () => { NOTES.unshift({ n: 'Untitled.md', t: '0m', raw: '# Untitled', h: '<h1>Untitled</h1><p class="muted">Nothing written yet</p>' }); open = open.map(i => i + 1); go(0) }
    $('ask').onclick = e => { if (e.currentTarget.getAttribute('aria-disabled') !== 'true') { asking = true; drawActs(); $('keep').focus() } }
  }
}
function tabKeys(el) {
  el.onkeydown = e => {
    const d = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (!d) return
    const all = [...el.querySelectorAll('[role=tab]')], to = all[(all.indexOf(e.target) + d + all.length) % all.length]
    e.preventDefault(); to.click(); el.querySelector('[aria-selected=true]')?.focus()
  }
}
function draw() {
  const n = NOTES[cur]
  $('path').textContent = 'Inbox/' + n.n
  $('open').innerHTML = open.map(i => `<button role="tab" data-n="${i}" aria-selected="${i === cur}" tabindex="${i === cur ? 0 : -1}">${esc(NOTES[i].n.length > 20 ? NOTES[i].n.slice(0, 18) + '…' : NOTES[i].n)}</button>`).join('')
  $('open').onclick = e => { const t = e.target.closest('[role=tab]'); if (t) go(+t.dataset.n) }
  $('ed').innerHTML = raw ? `<p><span class="hetu-label">real text</span></p><div class="raw gap">${esc(n.raw)}</div>` : `<div class="note">${n.h}</div>`
  $('raw-b').firstChild.textContent = raw ? 'Back to the note' : 'Real text'
  $('words').textContent = n.raw.split(/\s+/).length + ' words'
  drawFiles(); drawActs()
}
function drawLeft() {
  $('left-head').innerHTML = left === 'search' ? `<label class="field"><input id="q" aria-label="Search notes by name" placeholder="Search names" value="${esc(query)}"></label>` : ''
  $('left-head').hidden = left !== 'search'
  if (left === 'search') $('q').oninput = e => { query = e.target.value; drawFiles() }
  document.querySelectorAll('[data-tab]').forEach(t => { const on = t.dataset.tab === left; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1 })
  drawFiles()
}
document.querySelectorAll('[data-tab]').forEach(t => { t.onclick = () => { left = t.dataset.tab; drawLeft() } })
document.querySelectorAll('.app [role=tablist]').forEach(tabKeys)
let hi = 0
function drawHist() {
  list($('hist'), HIST.map(h => `<span class="muted when">${h[0]}</span><span class="name">${h[1]}</span>${h[2] ? `<span class="hetu-label">${h[2]}</span>` : ''}`), hi, i => { hi = i; drawHist() })
  const [, , , a, b] = HIST[hi]
  $('change').innerHTML = `${a ? `<p class="del">${a}</p>` : ''}<p class="add">${b}</p><div class="gap"><button id="back"><span>Put back</span></button> <span id="back-t"></span></div>`
  $('back').onclick = () => { $('back-t').innerHTML = '<span data-status="ok">DONE</span>'; setTimeout(() => { if ($('back-t')) $('back-t').textContent = '' }, 5000) }
}
$('raw-b').onclick = () => { raw = !raw; draw() }
$('sec-b').onclick = () => go2('security-window')

// themes: two colors
const clear = () => ['--ink', '--ground'].forEach(k => root.style.removeProperty(k))
const isDark = () => root.dataset.theme ? root.dataset.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches
document.addEventListener('hetu-theme', () => { clear(); ratio() })
const lum = h => { const [r, g, b] = [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4); return .2126 * r + .7152 * g + .0722 * b }
function ratio() {
  const now = k => root.style.getPropertyValue(k) || (isDark() ? { '--ink': '#ececec', '--ground': '#0b0b0b' } : { '--ink': '#0a0a0a', '--ground': '#fafafa' })[k]
  $('c-ink').value = now('--ink'); $('c-ground').value = now('--ground')
  const [a, b] = [lum(now('--ink')), lum(now('--ground'))].sort((x, y) => y - x), c = (a + .05) / (b + .05)
  $('c-ratio').innerHTML = `${c < 7 ? '<span data-status="warn">FAINT</span> ' : ''}${c.toFixed(1)} to 1`
}
$('c-ink').oninput = e => { root.style.setProperty('--ink', e.target.value); ratio() }
$('c-ground').oninput = e => { root.style.setProperty('--ground', e.target.value); ratio() }
$('c-reset').onclick = () => { clear(); ratio() }
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', ratio)

document.querySelectorAll('button[role=switch]').forEach(b => { b.onclick = () => { if (b.getAttribute('aria-disabled') === 'true') return; const on = b.getAttribute('aria-checked') !== 'true', w = b.nextElementSibling; b.setAttribute('aria-checked', on); if (!w?.matches('.meta, .num')) return; w.textContent = on ? 'on' : 'OFF'; on ? w.removeAttribute('data-status') : w.dataset.status = 'warn' } })
document.querySelectorAll('[role=radiogroup]').forEach(g => {
  const all = [...g.querySelectorAll('[role=radio]')], pick = b => { all.forEach(r => { r.setAttribute('aria-checked', r === b); r.tabIndex = r === b ? 0 : -1 }) }
  all.forEach((b, i) => { b.tabIndex = i ? -1 : 0; b.onclick = () => pick(b) })
  g.onkeydown = e => { const d = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key]; if (d) { e.preventDefault(); const to = all[(all.indexOf(e.target) + d + all.length) % all.length]; to.focus(); pick(to) } }
})

// a pane that narrows
let w = 44
const NR = [['a-very-long-name-that-no-pane-can-ever-show-whole.md', 'Projects/', '5d'], ['Summary.md', 'Inbox/', '1h'], ['中文菜谱.md', 'Reading/', '3d']]
function narrow() { $('n-box').style.width = w + 'ch'; $('n-w').textContent = w + ' cells'; $('n-rows').innerHTML = NR.map((r, i) => `<li ${i ? '' : 'aria-current="true"'}><span class="name">${r[0]}</span><span class="meta hint">${r[1]}</span><span class="meta">${r[2]}</span></li>`).join(''); $('n-foot').textContent = NR[0][0]; $('n-less').setAttribute('aria-disabled', w <= 20); $('n-more').setAttribute('aria-disabled', w >= 60) }
$('n-less').onclick = () => { w = Math.max(20, w - 4); narrow() }; $('n-more').onclick = () => { w = Math.min(60, w + 4); narrow() }

$('copy').onclick = async () => {
  const text = ['q1', 'q2', 'q3', 'q4'].map(q => document.querySelector(`label[for=${q}]`).firstChild.textContent + '\n' + ($(q).value.trim() || '(no answer)')).join('\n\n')
  try { await navigator.clipboard.writeText(text); $('copied').innerHTML = '<span data-status="ok">COPIED</span>'; setTimeout(() => { $('copied').textContent = '' }, 5000) }
  catch { $('q-wrap').hidden = false; $('q-out').value = text; $('q-out').focus(); $('q-out').select() }
}
drawLeft(); draw(); drawHist(); narrow(); ratio()

// what the search looks through, read from the page itself
const INDEX = [...document.querySelectorAll('.block')].map(b => {
  const name = b.querySelector('h3').textContent, group = b.parentElement.querySelector('h2').textContent
  return { a: b.id, name, group, t: [group, name, ...[...b.querySelectorAll(':scope > p.muted, figcaption')].map(e => e.textContent)].join(' ').toLowerCase(), c: b.querySelector('.code').textContent.toLowerCase() }
})
document.querySelectorAll('.forms li').forEach(li => { const [f, n, t] = [...li.children].map(e => e.textContent); INDEX.push({ a: 'formulas', name: f + ' ' + n, group: 'Formulas', t: (f + ' ' + n + ' ' + t + ' formulas').toLowerCase(), c: '' }) })
INDEX.push({ a: 'hetu', name: 'The working screen', group: 'hetu', t: 'hetu screen app demo theme two colors ink ground', c: '' }, { a: 'feedback', name: 'Give feedback', group: 'Feedback', t: 'feedback questions answers', c: '' })

// categories: one panel at a time, named in the address so a design can be linked
const cats = $('cats'), tabsAll = [...cats.querySelectorAll('[role=tab]')]
function show(a, focus) {
  const at = document.getElementById(a), panel = at?.closest('main > [role=tabpanel]')
  if (!panel) return false
  document.querySelectorAll('main > [role=tabpanel]').forEach(p => { p.hidden = p !== panel })
  tabsAll.forEach(t => { const on = t.getAttribute('aria-controls') === panel.id; t.setAttribute('aria-selected', on); t.tabIndex = on ? 0 : -1; if (on) $('t-cat').firstChild.textContent = t.querySelector('.name').textContent })
  openCats(false)
  if (at === panel) scrollTo(0, 0)
  else { at.scrollIntoView(); if (focus) at.focus({ preventScroll: true }) }
  return true
}
const go2 = (a, focus) => { if (location.hash.slice(1) !== a) history.pushState(null, '', '#' + a); show(a, focus) }
const openCats = on => { cats.classList.toggle('open', on); $('t-cat').setAttribute('aria-expanded', on) }
$('t-cat').onclick = () => openCats(!cats.classList.contains('open'))
cats.onclick = e => { const t = e.target.closest('[role=tab]'); if (t) go2(t.getAttribute('aria-controls')) }
cats.onkeydown = e => {
  const i = tabsAll.indexOf(e.target.closest('[role=tab]')), to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: tabsAll.length - 1 }[e.key]
  if (to === undefined || !tabsAll[to]) return
  e.preventDefault(); go2(tabsAll[to].getAttribute('aria-controls')); tabsAll[to].focus()
}
addEventListener('hashchange', () => show(location.hash.slice(1)))
addEventListener('popstate', () => show(location.hash.slice(1) || 'hetu'))

// one search over every design, its examples and its code
let hits = [], hitAt = 0
const find = $('find')
function search() {
  const q = find.value.trim().toLowerCase(), words = q.split(/\s+/).filter(Boolean)
  $('hits-f').hidden = q === ''; find.setAttribute('aria-expanded', q !== '')
  if (q === '') { find.removeAttribute('aria-activedescendant'); return }
  const rank = x => x.name.toLowerCase().startsWith(q) ? 0 : x.name.toLowerCase().includes(q) ? 1 : words.every(v => x.t.includes(v)) ? 2 : words.every(v => x.t.includes(v) || x.c.includes(v)) ? 3 : 9
  const found = INDEX.map(x => [rank(x), x]).filter(([k]) => k < 9).sort((a, b) => a[0] - b[0]).map(([, x]) => x)
  hits = found.slice(0, 10); hitAt = 0
  $('nohit').hidden = found.length > 0 && found.length <= 10
  $('nohit').textContent = found.length === 0 ? 'No design matches that' : `${found.length - 10} more, type to narrow`
  drawHits()
}
function drawHits() {
  $('hits').innerHTML = hits.map((x, i) => `<li role="option" id="hit-${i}" data-i="${i}"${i === hitAt ? ' data-active-item' : ''}><span class="name">${esc(x.name)}</span><span class="meta">${esc(x.group)}</span></li>`).join('')
  if (hits.length) { find.setAttribute('aria-activedescendant', 'hit-' + hitAt); $('hit-' + hitAt).scrollIntoView({ block: 'nearest' }) } else find.removeAttribute('aria-activedescendant')
}
const closeHits = () => { $('hits-f').hidden = true; find.setAttribute('aria-expanded', 'false') }
const take = i => { const x = hits[i]; if (!x) return; find.value = ''; closeHits(); find.blur(); go2(x.a, true) }
find.oninput = search; find.onfocus = search
find.onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); if (hits.length) { hitAt = (hitAt + (e.key === 'ArrowDown' ? 1 : hits.length - 1)) % hits.length; drawHits() } }
  else if (e.key === 'Enter') { e.preventDefault(); if (!$('hits-f').hidden) take(hitAt) }
  else if (e.key === 'Escape') { find.value = ''; closeHits() }
}
$('hits').onpointerdown = e => { const li = e.target.closest('li'); if (li) { e.preventDefault(); take(+li.dataset.i) } }
document.addEventListener('pointerdown', e => { if (!e.target.closest('#hits-f, #find-f')) closeHits() })
document.addEventListener('keydown', e => { if (e.key === '/' && !e.target.closest('input, textarea')) { e.preventDefault(); find.focus() } })

document.querySelectorAll('.sample button[aria-pressed], .sample button[role=checkbox]:not([aria-disabled])').forEach(b => { const k = b.hasAttribute('aria-pressed') ? 'aria-pressed' : 'aria-checked'; b.addEventListener('click', () => b.setAttribute(k, b.getAttribute(k) !== 'true')) })
document.querySelectorAll('.sample a').forEach(a => a.addEventListener('click', e => e.preventDefault()))
$('t-size').onclick = () => { const big = root.style.fontSize !== '18px'; root.style.fontSize = big ? '18px' : ''; $('t-size').firstChild.textContent = big ? 'Text 18' : 'Text 13' }
show(location.hash.slice(1)) || show('hetu')
