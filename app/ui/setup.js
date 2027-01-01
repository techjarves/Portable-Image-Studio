const $ = id => document.getElementById(id), root = document.documentElement
const dark = matchMedia('(prefers-color-scheme: dark)')
let theme = 'system', rowsKey = '', buttonsKey = '', heading = '', ready = false, lost = 0

const applyMode = () => { root.dataset.mode = theme === 'system' ? (dark.matches ? 'dark' : 'light') : theme }
dark.addEventListener('change', applyMode)
applyMode()

function make(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}
const tick = () => { const box = make('i', { ariaHidden: 'true' }); box.innerHTML = '<svg viewBox="0 0 24 24"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>'; return box }

function drawRow({ name, how, result, bar }) {
  const row = make('li', { className: how }, tick(), make('b', { textContent: name }), make('span', { className: 'result', textContent: result }))
  if (how === 'now') row.ariaCurrent = 'step'
  if (bar) row.append(make('div', { className: 'load' }, make('div', { role: 'progressbar', ariaLabel: name, ariaValueMin: '0', ariaValueMax: '100' }, make('u')), make('p', {}, make('span'), make('span'))))
  return row
}

async function answer(value) {
  for (const button of $('buttons').children) button.disabled = true
  await fetch('/api/setup/answer', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ answer: value }) }).catch(() => {})
}

function draw(page) {
  theme = page.theme
  applyMode()
  $('title').textContent = page.title
  $('gist').textContent = page.gist
  // Rows are only made again when a step changes, so the turning ring and the bar move smoothly.
  const key = JSON.stringify(page.rows.map(row => [row.name, row.how, row.result, !!row.bar]))
  if (key !== rowsKey) { rowsKey = key; $('steps').replaceChildren(...page.rows.map(drawRow)) }
  page.rows.forEach((row, i) => {
    if (!row.bar) return
    const node = $('steps').children[i], percent = Math.floor(row.bar.part * 100), [text, left] = node.querySelectorAll('.load span')
    node.querySelector('.result').textContent = `${percent}%`
    node.querySelector('[role]').ariaValueNow = String(percent)
    node.querySelector('u').style.width = `${row.bar.part * 100}%`
    text.textContent = row.bar.text
    left.textContent = row.bar.left
  })
  $('foot').className = page.problem ? 'foot-setup bad' : 'foot-setup'
  $('foot').hidden = !page.problem && !page.note && !page.buttons.length
  $('note').textContent = page.problem || page.note
  if (JSON.stringify(page.buttons) !== buttonsKey) {
    buttonsKey = JSON.stringify(page.buttons)
    $('buttons').replaceChildren(...page.buttons.map(([value, label]) => make('button', { type: 'button', textContent: label, onclick: () => answer(value) })))
    $('buttons').firstChild?.focus()
  }
  const step = page.rows.find(row => row.how === 'now')?.name || '', spoken = `${page.title}. ${page.problem || step}`
  if (spoken !== heading) { heading = spoken; $('spoken').textContent = spoken }
}

const closed = () => draw({ theme, title: ready ? 'The app did not open' : 'Setup was closed', gist: 'Open the app again the same way. Setup continues where it stopped.', rows: [], problem: '', note: '', buttons: [] })

function connect() {
  const events = new EventSource('/api/setup')
  events.onmessage = event => { lost = 0; const page = JSON.parse(event.data); ready = page.title === 'Ready'; draw(page) }
  // The app answers on this address now.
  events.addEventListener('app', () => { events.close(); location.reload() })
  events.onerror = () => {
    lost ||= Date.now()
    if (Date.now() - lost > (ready ? 60000 : 8000)) closed()
    // Some browsers give up when nothing answers, so ask again.
    if (events.readyState === EventSource.CLOSED) setTimeout(connect, 500)
  }
}
connect()
