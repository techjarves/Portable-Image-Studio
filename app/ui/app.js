const $ = id => document.getElementById(id)
const { body } = document
const root = document.documentElement
const prompt = $('prompt'), deck = $('deck'), picture = $('picture')
const SHAPES = { square: ['Square', 1024, 1024], wide: ['Wide', 1344, 768], tall: ['Tall', 768, 1344] }
const store = JSON.parse(localStorage.getItem('draft') || '{}')
const form = { shape: 'wide', mode: '', count: 1, steps: '', seed: '', lora: '', strength: 1, ...store.form }
let state = null, images = [], shown = null, photos = [], centreCard = null, clock = 0, activePreview = null, statusText = '', offline = false, arriving = 0, awaited = 0, finished = ''

// A refresh starts with an empty box. Only the choices, such as shape and quality, are remembered.
prompt.value = ''

async function post(route, data = {}) {
  let response
  try { response = await fetch(`/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) } catch { throw new Error('The app has stopped. Start it again with the launcher.') }
  const answer = await response.json()
  if (!response.ok) throw new Error(answer.error)
  return answer
}
const guard = action => async event => { try { await action(event) } catch (error) { showNotice(error.message) } }
const saveDraft = () => localStorage.setItem('draft', JSON.stringify({ form }))
const make = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node }
const gigabytes = bytes => `${(bytes / 1e9).toFixed(1)} GB`
const amount = bytes => bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : gigabytes(bytes)
const getLabel = (item, fresh) => item.have ? 'Continue download' : fresh
const spoken = seconds => seconds < 90 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`
const model = () => state?.models.find(item => item.id === state.settings.modelId) || state?.models[0]

// ── Picture and pages ──

// The picture is as large as fits, with its words and buttons right under it.
function layout() {
  const { naturalWidth: w, naturalHeight: h } = picture, view = $('view'), about = $('about')
  if (!w) return
  view.style.paddingTop = ''
  const style = getComputedStyle(view), room = view.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
  const top = parseFloat(style.paddingTop), tall = view.clientHeight - top - parseFloat(style.paddingBottom) - parseFloat(style.rowGap)
  let width = room
  const fit = height => {
    // The words can take more lines under a narrow picture, which leaves the picture less height.
    for (let pass = 0; pass < 4; pass++) {
      about.style.width = `${Math.min(room, Math.max(width, 600))}px`
      width = Math.min(room, Math.max(120, height - about.offsetHeight) * w / h)
    }
  }
  fit(tall)
  // The back button sits beside a narrow picture. A wide one starts below it.
  const back = $('leave'), beside = back.offsetWidth + 16
  if (getComputedStyle(back).position === 'absolute' && (room - width) / 2 < beside) {
    const taken = back.offsetHeight + 16
    view.style.paddingTop = `${top + taken}px`
    fit(tall - taken)
  }
  Object.assign(picture.style, { width: `${width}px`, height: `${width * h / w}px` })
}

const calm = matchMedia('(prefers-reduced-motion: reduce)')

let pictureTurn = 0
async function showPicture(url) {
  const turn = ++pictureTurn
  const next = new Image()
  next.src = url
  try { await next.decode() } catch { return }
  if (turn !== pictureTurn) return
  picture.src = url
  await picture.decode().catch(() => {})
  if (turn !== pictureTurn) return
  layout()
}

// On a phone, focusing would open the keyboard over the pictures.
const focusPrompt = () => { if (matchMedia('(hover: hover)').matches) prompt.focus({ preventScroll: true }) }
function setView(view) {
  body.dataset.view = view
  $('viewer').inert = view !== 'picture'
  layout()
  if (view === 'write') { fit(); if (body.dataset.page === 'words') focusPrompt() }
  track()
}
function setPage(page) {
  const returning = trail.includes(page)
  body.dataset.page = page
  picked.clear()
  $('where').textContent = { all: 'Library', models: 'Models', settings: 'Settings' }[page] || ''
  if (body.dataset.view !== 'write') setView('write')
  if (page === 'words') { fit(); focusPrompt() } else $('back').focus()
  if (page === 'models') { viewed = state.download?.modelId || null; setKind('models') }
  if (page === 'all') {
    // Coming back shows the same pictures at the same place.
    if (!returning) { $('find').value = ''; allTop = 0 }
    const top = allTop
    drawAll()
    $('find').closest('.page').scrollTop = top
    if (matchMedia('(hover: hover)').matches) $('find').focus({ preventScroll: true })
  }
  track()
}

// The screens passed on the way here, kept in the browser's history so its own back button works too.
// Going to a screen that is already on the way goes back to it, so back never runs in circles.
let trail = ['words'], moving = false, allTop = 0
const screenNow = () => body.dataset.page !== 'words' ? body.dataset.page : body.dataset.view === 'picture' ? 'picture' : 'words'
function track() {
  const screen = screenNow(), place = trail.indexOf(screen), steps = trail.length - 1 - place
  if (moving || !steps) return
  if (place >= 0) { moving = true; trail = trail.slice(0, place + 1); history.go(-steps) } else { trail = [...trail, screen]; history.pushState({ trail }, '') }
}
function goBack() { if (trail.length > 1) history.back(); else setPage('words') }
addEventListener('popstate', event => {
  const ours = moving
  moving = false
  if (ours) { trail = event.state?.trail || ['words']; return track() }
  const next = event.state?.trail || ['words'], screen = next.at(-1)
  // Set before the screen changes, so a page on the way back is known to be one already visited.
  trail = next
  if (screen === screenNow()) return
  if (screen === 'picture' && shown) { body.dataset.page = 'words'; setView('picture'); $('viewer').focus({ preventScroll: true }) } else setPage(screen === 'picture' ? 'words' : screen)
})
history.replaceState({ trail }, '')
function fit() {
  prompt.placeholder = photos.length ? 'Say what to change' : 'Describe your picture'
  prompt.style.height = '0'
  prompt.style.height = `${Math.max(28, Math.min(112, prompt.scrollHeight))}px`
}

// ── Home cards ──

const small = image => image.thumb ? `/thumbs/${image.file}?800` : `/images/${image.file}`
const newCard = make('button', { type: 'button', className: 'card new', ariaLabel: 'New picture', onclick: event => {
  // The button inside the card opens the file picker. From the keyboard, Enter on the card does the same.
  const asked = event.target.closest('.ask') || !event.detail
  if (centreCard === null && !dragged && asked && !newCard.querySelector('.ask').hidden) $('photo-file').click(); else pickCard(null)
} })
newCard.innerHTML = '<canvas class="live" hidden></canvas><div><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="m4 17 5-5 4 4 2-2 5 4"/><circle cx="15.500" cy="8.500" r="1.200"/></svg><b class="percent" hidden></b><strong></strong><small></small><span class="ask">Edit a photo</span></div><p hidden><span></span></p>'
const live = newCard.querySelector('.live')
const cards = new WeakMap()
function cardFor(image) {
  if (!image) return newCard
  if (!cards.has(image)) {
    const words = image.prompt || image.file
    cards.set(image, make('button', { type: 'button', className: 'card', ariaLabel: `Picture: ${words}`, onclick: () => pickCard(image) }, make('img', { alt: '', src: small(image), draggable: false }), make('p', {}, make('span', { textContent: words }))))
  }
  return cards.get(image)
}
// Small copies are soft at this size, so cards near the middle load the full picture.
async function sharpen(image) {
  const view = cardFor(image).firstChild, url = `/images/${image.file}`
  if (view.dataset.full) return
  view.dataset.full = '1'
  const full = new Image()
  full.src = url
  try { await full.decode(); view.src = url } catch { delete view.dataset.full }
}
const places = new WeakMap()
function deckSize() {
  // The cards leave some air above and below. The Back to first button sits in it.
  const room = deck.clientHeight, height = Math.min(room * .87, room - 56, innerWidth * .9, 600), width = height * .76, gap = innerWidth < 720 ? 14 : 28, side = .8
  return { height, width, gap, side, reach: Math.ceil((innerWidth / 2 - width / 2) / (width * side + gap)) + 1 }
}
function drawDeck() {
  const { height, width, gap, side, reach } = deckSize()
  if (height <= 0) return
  if (rolling) { cancelAnimationFrame(rolling); rolling = 0; for (const node of deck.children) node.style.transition = '' }
  if (!images.includes(centreCard)) centreCard = null
  const list = [null, ...images], total = list.length, middle = list.indexOf(centreCard)
  deck.style.setProperty('--w', `${width}px`); deck.style.setProperty('--h', `${height}px`)
  const wanted = new Set(), front = cardFor(centreCard), shift = front.isConnected ? -places.get(front) : 0
  list.forEach((image, index) => {
    // The cards go round in a circle.
    let place = ((index - middle) % total + total) % total
    if (place > total / 2) place -= total
    const far = Math.abs(place)
    if (far > reach) return
    const node = cardFor(image), x = far ? Math.sign(place) * (width / 2 + gap + width * side / 2 + (far - 1) * (width * side + gap)) : 0
    // A card that goes round the back must not cross the window.
    const jumps = !node.isConnected || Math.abs(place - places.get(node) - shift) > 1
    if (jumps) node.style.transition = 'none'
    places.set(node, place); wanted.add(node)
    node.style.transform = `translate(-50%, -50%) translateX(${x}px) scale(${far ? side : 1})`
    node.classList.toggle('on', !far)
    node.tabIndex = far ? -1 : 0
    if (!node.isConnected) deck.append(node)
    if (jumps) { void node.offsetWidth; node.style.transition = '' }
    if (image && far < 2) sharpen(image)
  })
  for (const node of [...deck.children]) if (!wanted.has(node)) node.remove()
  $('to-new').hidden = !centreCard
  // Halfway between the cards and the box.
  deck.parentNode.style.setProperty('--lift', `${((deck.clientHeight - height) / 2 - ($('form').offsetTop - deck.offsetTop - deck.clientHeight)) / 2}px`)
  $('see-all').hidden = !images.length
  drawGlow()
}
function moveDeck(steps) {
  const list = [null, ...images], hadFocus = deck.contains(document.activeElement)
  centreCard = list[((list.indexOf(centreCard) + steps) % list.length + list.length) % list.length]
  drawDeck()
  if (hadFocus) cardFor(centreCard).focus({ preventScroll: true })
}
// Rolls the row back to the first card, the shorter way round. A long row skips the cards in between,
// so it takes about as long from picture 100 as from picture 10.
let rolling = 0
function rollHome() {
  const { height, width, gap, side, reach } = deckSize(), list = [null, ...images], total = list.length, middle = list.indexOf(centreCard)
  centreCard = null
  if (middle < 1 || height <= 0 || calm.matches) return drawDeck()
  const way = middle <= total / 2 ? 1 : -1, distance = way > 0 ? middle : total - middle, steps = Math.min(distance, reach * 2 + 1)
  drawDeck()
  // Counted from the first card: the near half of the trip shows its neighbours, the far half those of the card you were on.
  const at = slot => list[((slot <= steps / 2 ? slot * way : middle + (slot - steps) * way) % total + total) % total]
  const length = 450 + steps * 60, start = performance.now()
  const frame = now => {
    const part = Math.min(1, Math.max(0, (now - start) / length)), eased = part < .5 ? 4 * part ** 3 : 1 - (2 - 2 * part) ** 3 / 2, here = steps * (1 - eased)
    if (part === 1) return drawDeck()
    const slots = [], shown = new Set()
    for (let slot = Math.ceil(here - reach - 1); slot <= here + reach + 1; slot++) slots.push(slot)
    for (const slot of slots.sort((a, b) => Math.abs(a - here) - Math.abs(b - here))) {
      const node = cardFor(at(slot)), away = (slot - here) * way, far = Math.abs(away)
      if (shown.has(node)) continue
      shown.add(node); places.set(node, Math.round(away))
      const x = Math.sign(away) * (Math.min(far, 1) * (width / 2 + gap + width * side / 2) + Math.max(far - 1, 0) * (width * side + gap))
      node.style.transition = 'none'
      node.style.transform = `translate(-50%, -50%) translateX(${x}px) scale(${1 - (1 - side) * Math.min(far, 1)})`
      node.classList.toggle('on', node === newCard)
      if (!node.isConnected) deck.append(node)
    }
    for (const node of [...deck.children]) if (!shown.has(node)) node.remove()
    rolling = requestAnimationFrame(frame)
  }
  frame(start)
}
let dragged = false
function pickCard(image) {
  if (dragged) return
  if (centreCard !== image) { centreCard = image; drawDeck() } else if (image) openImage(image); else prompt.focus()
}
function paint(canvas, source) {
  const w = source.naturalWidth || source.width, h = source.naturalHeight || source.height, scale = Math.max(canvas.width / w, canvas.height / h)
  canvas.getContext('2d').drawImage(source, (canvas.width - w * scale) / 2, (canvas.height - h * scale) / 2, w * scale, h * scale)
}
let glowing = '', glowTurn = 0
// The colours behind the cards come from the picture in the middle. The new picture card keeps one plain look.
async function drawGlow() {
  const url = centreCard ? small(centreCard) : ''
  if (url === glowing) return
  glowing = url
  const turn = ++glowTurn, [first, second] = document.querySelectorAll('.glow canvas')
  if (!url) { first.classList.remove('on'); second.classList.remove('on'); return }
  const source = new Image()
  source.src = url
  try { await source.decode() } catch { if (turn === glowTurn) glowing = null; return }
  if (turn !== glowTurn) return
  const next = first.classList.contains('on') ? second : first
  paint(next, source)
  next.classList.add('on'); (next === first ? second : first).classList.remove('on')
}
// The first card shows the photo to change, or the picture while it is being made.
async function drawNew() {
  const busy = arriving || (state?.job && state.job.kind !== 'tune'), photo = photos.at(-1), text = newCard.querySelector('div'), caption = newCard.querySelector('p')
  newCard.classList.toggle('busy', !!busy)
  text.querySelector('svg').toggleAttribute('hidden', !!busy)
  text.querySelector('.percent').hidden = !busy
  // While a picture is being made, tick() writes the step and the time left here.
  if (!busy) text.querySelector('strong').textContent = 'Make a new picture'
  if (!busy) text.querySelector('small').textContent = 'Write what you want to see'
  const canAsk = !busy && !photo && !!model()?.canEdit
  text.querySelector('.ask').hidden = !canAsk
  newCard.ariaLabel = canAsk ? 'New picture. Edit a photo' : 'New picture'
  const making = busy && activePreview
  live.hidden = !making && !photo
  newCard.classList.toggle('over', !live.hidden)
  newCard.classList.toggle('forming', !!making)
  text.hidden = !live.hidden && !busy
  caption.hidden = !photo || !!busy
  caption.firstChild.textContent = 'Your photo'
  if (photo && !making) {
    const source = new Image()
    source.src = photo.url
    await source.decode().catch(() => {})
    if (photo !== photos.at(-1) || activePreview) return
    live.width = source.naturalWidth; live.height = source.naturalHeight
    live.getContext('2d').drawImage(source, 0, 0)
  }
}
async function showPreview(id, data) {
  const source = new Image()
  source.src = `data:image/png;base64,${data}`
  try { await source.decode() } catch { return }
  if (!state?.job) return
  activePreview = id
  // Previews are tiny. Enlarging in two steps keeps them smooth.
  let from = source
  for (const width of [160, 640]) {
    const canvas = make('canvas', { width, height: Math.round(width * source.naturalHeight / source.naturalWidth) })
    const context = canvas.getContext('2d')
    context.imageSmoothingQuality = 'high'
    context.drawImage(from, 0, 0, canvas.width, canvas.height)
    from = canvas
  }
  live.width = from.width; live.height = from.height
  live.getContext('2d').drawImage(from, 0, 0)
  drawNew()
}

// ── Controls ──

function choices(id, options, value, pick) {
  const box = $(id)
  const key = JSON.stringify([options, value])
  if (box.dataset.key === key) return
  const focused = box.contains(document.activeElement)
  box.dataset.key = key
  box.querySelectorAll('label').forEach(item => item.remove())
  for (const [item, name] of options) {
    const input = make('input', { type: 'radio', name: id, value: item, checked: item === value })
    input.addEventListener('change', () => pick(item))
    box.append(make('label', {}, input, name))
    if (focused && item === value) input.focus()
  }
}

// One button that steps through its options.
function chip(id, title, options, value, pick) {
  const at = options.findIndex(([item]) => item === value), next = options[(at + 1) % options.length]
  const name = options[at]?.[1] || ''
  $(id).replaceChildren(name)
  $(id).title = `${title}: ${options.map(([, label]) => label).join(', ')}`
  $(id).ariaLabel = `${title}: ${name}. Change to ${next[1]}`
  $(id).onclick = () => { pick(next[0]); saveDraft(); drawControls() }
}
const shapeOptions = () => [...(photos.length ? [['photo', 'Same as photo']] : []), ...Object.entries(SHAPES).map(([id, [name]]) => [id, name])]
function drawControls() {
  const current = model()
  if (!current) return
  if (form.shape === 'photo' && !photos.length) form.shape = 'wide'
  if (!current.modes.some(mode => mode.id === form.mode)) form.mode = current.defaultMode
  chip('shape', 'Shape', shapeOptions(), form.shape, value => { form.shape = value })
  $('shape').prepend(make('i', { className: form.shape }))
  $('quality').hidden = current.modes.length < 2
  chip('quality', 'Quality', current.modes.map(mode => [mode.id, mode.name]), form.mode, value => { form.mode = value })
  drawLora()
  choices('theme', [['system', 'Same as computer'], ['light', 'Light'], ['dark', 'Dark']], state.settings.theme, guard(theme => post('settings', { theme })))
  choices('count', [1, 2, 4].map(n => [n, String(n)]), form.count, value => { form.count = value; saveDraft(); drawControls() })
  $('edit').hidden = !current.canEdit
  $('all').classList.toggle('noedit', !current.canEdit)
  $('add-photo').hidden = !current.canEdit || photos.length >= current.maxPhotos
  $('computer').textContent = [state.computer.name, { cuda: 'NVIDIA CUDA', vulkan: 'Vulkan', metal: 'Apple Metal', cpu: 'processor only' }[state.computer.engine]].filter(Boolean).join(', ')
  drawFolder(); drawVersion()
  $('tune').disabled = !!state.job
  $('tune').textContent = state.job?.kind === 'tune' ? `Testing, ${percent(state.job.part)}` : 'Find the fastest settings'
  drawGo(); drawNew()
}

// The chosen LoRA, if its file is still there and it suits the model. It stays chosen for when its own model comes back.
const fitsModel = lora => lora.fits[model().id] !== false
const usedLora = () => state.loras.find(lora => lora.file === form.lora && fitsModel(lora))
function drawLora() {
  const used = usedLora(), { loras } = state
  $('lora').hidden = !loras.length
  $('lora').firstElementChild.textContent = used ? used.name : 'LoRA'
  $('lora').classList.toggle('on', !!used)
  $('lora').ariaLabel = `LoRA: ${used ? used.name : 'none'}. Choose a LoRA`
  if (!$('loras').open) return
  const pick = (file, name, note, usable = true) => make('label', {}, make('input', { type: 'radio', name: 'lora', value: file, checked: usable && file === (used?.file || ''), disabled: !usable, onchange: () => { form.lora = file; saveDraft(); drawLora() } }), make('span', {}, make('b', { textContent: name }), ...(note ? [make('small', { textContent: note })] : [])))
  const focus = document.activeElement?.name === 'lora'
  // The ones that suit the model come first.
  const sorted = [...loras].sort((a, b) => fitsModel(b) - fitsModel(a))
  $('lora-list').replaceChildren(pick('', 'None'), ...sorted.map(lora => pick(lora.file, lora.name, !fitsModel(lora) ? `Not made for ${model().name}` : lora.fits[model().id] === null ? 'May not suit this model' : '', fitsModel(lora))))
  if (focus) $('lora-list').querySelector(':checked')?.focus()
  $('lora-strength').hidden = !used
  $('lora-range').value = form.strength; $('lora-amount').textContent = `${Math.round(form.strength * 100)}%`
}

function drawVersion() {
  $('new-version').hidden = !state.update
  $('version').textContent = `Version ${state.version}${state.update ? `. Version ${state.update.version} is available.` : ''}`
}

function drawFolder() {
  const { chosen, missing } = state.pictures, code = textContent => make('code', { textContent })
  $('folder').replaceChildren(...(missing ? [code(chosen), ' is not connected, so new pictures go to the ', code('outputs'), ' folder for now.']
    : chosen ? ['New pictures are saved in ', code(chosen)] : ['Saved in the ', code('outputs'), ' folder.']))
  $('reset-folder').hidden = !chosen
}

function drawGo() {
  const { job, download } = state
  body.toggleAttribute('data-busy', !!job)
  const button = $('go')
  if (job) button.textContent = job.cancelling ? 'Stopping' : 'Stop'
  else button.textContent = model().installed ? (photos.length ? 'Change it' : 'Make it') : download ? 'See download' : getLabel(model(), 'Download model')
  button.disabled = !!job?.cancelling
  tick()
}

const STAGES = { queued: 'Waiting', loading: 'Loading the model', tuning: 'Testing settings', preparing: 'Getting ready', waiting: 'Getting ready', conditioning: 'Reading your words', vae_encode: 'Reading your photo', vae_decode: 'Finishing the picture', encoding: 'Finishing the picture' }
const percent = part => `${Math.floor((part || 0) * 100)}%`
let farthest = { key: '', part: 0 }
function tick() {
  if (!state) return
  const { job, download, loading } = state
  // `stage` is what screen readers hear; the numbers after it change too often to be read out.
  let stage = '', detail = '', part = 0
  if (job) {
    const elapsed = Date.now() - clock - job.startedAt
    // With several pictures, the time left and the bar cover all of them. The ones still to come should take as long as this one.
    const after = job.count - job.index - 1
    const left = job.expectedMs ? (Math.max(0, job.expectedMs - elapsed) + after * job.expectedMs) / 1000 : null
    stage = job.stage === 'sampling' ? `Step ${Math.min((job.step ?? 0) + 1, job.steps)} of ${job.steps}` : STAGES[job.stage] || 'Getting ready'
    if (job.count > 1) stage = `Picture ${job.index + 1} of ${job.count}. ${stage}`
    if (job.part !== null) { part = job.part; detail = `, ${percent(part)}` } else if (job.stage !== 'loading') {
      if (left > 1) detail = `, about ${spoken(left)} left${after ? ` for all ${job.count}` : ''}`
      const steps = job.steps ? (job.stage === 'sampling' ? (job.step ?? 0) / job.steps * .88 : /decode|encoding/.test(job.stage) ? .9 : 0) : 0
      part = (job.index + (job.expectedMs ? Math.min(.97, elapsed / job.expectedMs) : steps)) / job.count
      // A new estimate may be longer; the bar waits for it instead of moving back.
      farthest = { key: job.id, part: farthest.key === job.id ? Math.max(farthest.part, part) : part }
      part = farthest.part
    }
  } else if (download) {
    part = download.done / download.total
    stage = { checking: 'Checking the download', waiting: 'Connection lost. Trying again' }[download.phase] || 'Downloading'
    detail = `, ${percent(part)}${download.rate > 1e5 && download.phase !== 'checking' ? `, about ${spoken((download.total - download.done) / download.rate)} left` : ''}`
  } else if (loading) {
    part = loading.part
    stage = 'Loading the model'
    detail = `, ${percent(part)}`
  } else if (!model().installed) stage = model().have ? `Paused at ${percent(model().have / model().toDownload)}` : `${gigabytes(model().toDownload)} once${model().commercial ? '' : ', non-commercial use'}`
  if (offline) { stage = 'The app has stopped. Start it again with the launcher.'; detail = '' }
  const picturing = job && job.kind !== 'tune' && !offline
  if (picturing) {
    const [number, step, rest] = newCard.querySelectorAll('.percent, strong, small'), left = detail.includes('left') ? detail.slice(2) : ''
    for (const [node, text] of [[number, percent(part)], [step, stage], [rest, left && left[0].toUpperCase() + left.slice(1)]]) if (node.textContent !== text) node.textContent = text
  }
  drawLoaded()
  // A model loading on its own is shown in the pill at the top.
  const quiet = loading && !job && !download && !offline, line = picturing || quiet ? '' : stage + detail
  if (line !== statusText) $('status').textContent = statusText = line
  const say = stage || finished
  if ($('spoken').textContent !== say) $('spoken').textContent = say
  document.title = job || download ? `${percent(part)} Portable Image Studio` : 'Portable Image Studio'
  $('progress').style.transform = `scaleX(${quiet ? 0 : part})`
}
setInterval(tick, 200)

// The model pill beside the app's name. The name stays put; the ring and the right end show whether it is in memory.
// The model at the top right. While it is not on this computer, it says so and leads to the download.
function drawLoaded() {
  const { job, loading, loaded, download } = state
  const coming = loading?.modelId || (job?.stage === 'loading' && job.modelId) || null
  // A chosen model that still has to be downloaded comes first, even while another one is loaded.
  const item = !coming && !model().installed ? model() : state.models.find(item => item.id === (coming || loaded)) || model(), ready = !coming && loaded === item.id
  const getting = !coming && !item.installed && download?.modelId === item.id ? download : null, missing = !coming && !item.installed && !getting
  const part = getting ? getting.done / getting.total : coming ? (loading ? loading.part : job.part) || 0 : ready ? 1 : 0
  const how = getting ? 'downloading' : coming ? 'loading' : ready ? 'loaded' : item.installed ? 'not loaded' : 'not downloaded', key = [item.name, how, item.have, part, !!job, offline].join()
  if ($('loaded').dataset.key === key) return
  Object.assign($('loaded').dataset, { key, how })
  $('loaded').hidden = offline
  $('loaded').style.setProperty('--part', part)
  $('loaded-name').textContent = missing ? getLabel(item, 'Download model') : item.name
  $('loaded-logo').src = missing ? 'logos/get.svg' : logoFile(item)
  $('loaded-part').replaceChildren(...(coming || getting ? [make('span', { textContent: getting ? 'Downloading ' : 'Loading ' }), percent(part)] : []))
  $('model').title = missing ? 'Download a model' : 'Choose a model'
  $('model').ariaLabel = missing ? `${getLabel(item, 'Download model')}. ${item.name} is not on this computer` : `Model: ${item.name}, ${how}. Choose a model`
  $('unload').hidden = !ready || !!job
  $('load').hidden = !!coming || ready || !item.installed || !!job
  $('unload').title = $('unload').ariaLabel = `Unload ${item.name}`
  $('load').ariaLabel = `Load ${item.name}`
}

// What the chosen model is doing, for its card: the button loads or unloads it.
function drawPower() {
  const { job, loading, loaded, memory } = state, button = $('power')
  if (!button) return
  const id = state.settings.modelId, part = loading?.modelId === id ? loading.part : job?.stage === 'loading' && job.modelId === id ? job.part || 0 : null, ready = part === null && loaded === id
  const size = bytes => (bytes / 1024 ** 3).toFixed(1)
  button.textContent = part !== null ? `Loading ${percent(part)}` : ready ? 'Unload model' : 'Load model'
  button.className = ready || part !== null ? 'line' : 'go'
  button.disabled = part !== null || !!job || offline
  $('memory').textContent = part !== null ? 'Loading into memory' : !ready ? 'Not loaded, so it takes no memory' : !memory ? 'Loaded' : memory.split ? `Loaded. Takes ${size(memory.used)} GB, split between the graphics card and normal memory` : `Loaded. Takes ${size(memory.used)} GB${memory.total ? ` of ${Math.round(memory.total / 1024 ** 3)} GB` : ' of'} ${memory.card ? 'graphics memory' : 'memory'}`
}
let agreed = null
function ask(title, text, no, yes, run) {
  $('sure-title').textContent = title; $('sure-text').textContent = text; $('sure-no').textContent = no; $('sure-yes').textContent = yes
  agreed = run; $('sure').returnValue = ''; $('sure').showModal()
}
const loadedModel = () => state.models.find(item => item.id === state.loaded)
const askUnload = () => ask(`Unload ${(loadedModel() || model()).name}?`, 'This frees the memory it uses. Your next picture will load it again first.', 'Keep it', 'Unload', () => post('unload'))
// The app keeps one model in memory, so choosing another one unloads the first. Its card stays open and shows the loading.
function useModel(item, then = () => {}) {
  const old = loadedModel(), change = async () => { viewed = item.id; await post('settings', { modelId: item.id }); then() }
  if (!old || old.id === item.id) return change()
  ask(`Switch to ${item.name}?`, state.job ? `The picture being made is finished first. Your next one unloads ${old.name} and loads ${item.name}.` : `This unloads ${old.name} and loads ${item.name}. It takes a few seconds.`, 'Not now', 'Switch', change)
}
const licence = item => item.custom ? 'Check the license that came with this file.' : make('span', {}, make('b', { textContent: item.commercial ? 'Commercial use allowed. ' : 'Non-commercial use only. ' }), make('a', { href: item.licenseUrl, target: '_blank', rel: 'noreferrer', textContent: item.license }))
// The download and the memory a model takes while it works are different numbers, so each has its own line.
const facts = item => make('dl', { className: 'facts' }, ...[['Download', item.size && gigabytes(item.size)], ['Memory for a new picture', item.needs && `${item.needs.picture} GB`], ['Memory for a photo edit', item.needs && (item.needs.edit ? `${item.needs.edit} GB` : 'Not possible')]]
  .filter(([, value]) => value).map(([name, value]) => make('div', {}, make('dt', { textContent: item.custom ? 'Size' : name }), make('dd', { textContent: value }))))
// Only the best model for this computer gets a label. What the others need is in their note.
const best = item => item.fit?.level === 'best'
const LOGOS = { 'qwen-image-2.1': 'qwen', 'flux2-klein-4b': 'flux', 'flux2-klein-4b-small': 'flux', 'z-image-turbo': 'alibaba' }
const logoFile = item => `logos/${LOGOS[item.id] || 'own'}.svg`
const logo = item => make('span', { className: 'logo' }, make('img', { src: logoFile(item), alt: '' }))
let modelsKey = '', viewed = null
// The Models screen shows the models or the LoRA files, each as a list with one open beside it.
let kind = 'models', viewedLora = null
function setKind(next) {
  kind = next
  for (const button of document.querySelectorAll('[data-kind]')) button.setAttribute('aria-pressed', button.dataset.kind === kind)
  drawModels()
}
const entry = (focus, open, run, logo, name, note, size) => {
  const row = make('button', { type: 'button', className: 'entry', onclick: run }, logo, make('span', { className: 'who' }, make('b', { textContent: name }), note), make('span', { className: 'size', textContent: size }))
  row.dataset.focus = `pick ${focus}`
  row.setAttribute('aria-expanded', open)
  if (open) row.setAttribute('aria-controls', 'model-card')
  return row
}
const loraLogo = () => make('span', { className: 'logo' }, make('img', { src: 'logos/lora.svg', alt: '' }))
function chooseLora(file) { form.lora = file; saveDraft(); drawLora(); drawModels() }
function loraCard(lora) {
  const known = state.models.filter(item => lora.fits[item.id]), ready = known.find(item => item.installed), using = usedLora() === lora
  const row = (name, value) => make('div', {}, make('dt', { textContent: name }), make('dd', { className: 'wide', textContent: value }))
  const words = make('div', { className: 'words' }), action = make('div', { className: 'do' })
  const say = (text, style = 'rule') => words.append(make('p', { className: style, textContent: text }))
  const button = (label, run, style = 'go') => { const node = make('button', { type: 'button', className: style, textContent: label, onclick: guard(run) }); node.dataset.focus = lora.file; action.append(node) }
  if (using) { say('Used for your next pictures.'); button('Stop using', () => chooseLora(''), 'line') }
  else if (fitsModel(lora)) { say('Check the license that came with this file.'); button('Use this', () => chooseLora(lora.file)) }
  else if (ready) { say(`It does not work with ${model().name}, which you use now.`); button(`Use with ${ready.name}`, () => useModel(ready, () => chooseLora(lora.file))) }
  else if (known.length) { say(`Download ${known[0].name} first.`); button('See model', () => { viewed = known[0].id; setKind('models') }) }
  else say(lora.made ? `Add a ${lora.made} model first.` : 'None of the models here can use this file.', 'bad')
  return make('article', { className: 'model panel', id: 'model-card' }, make('div', { className: 'face' }, loraLogo()), make('h3', { textContent: lora.name }), make('p', { className: 'gist', textContent: 'A LoRA that adds a style or character.' }),
    make('dl', { className: 'facts' }, row('Works with', known.map(item => item.name).join(', ') || (lora.made ? `${lora.made} models` : Object.values(lora.fits).includes(null) ? 'Not known. Try it.' : 'No model here')), row('Size', amount(lora.size)), ...(using ? [row('Strength', `${Math.round(form.strength * 100)}%`)] : [])),
    make('p', { className: 'rule tell', textContent: 'Some LoRAs need a special word in your description. Check the page you got it from.' }), make('div', { className: 'foot' }, words, action))
}
function drawLoras() {
  const { loras } = state, shown = loras.find(lora => lora.file === viewedLora) || usedLora() || loras[0]
  if (!shown) {
    $('models').replaceChildren(make('div', { className: 'none' }, make('h3', { textContent: 'No LoRAs yet' }), make('p', { textContent: 'A LoRA is a small file that gives your pictures a style or character. Add one, then choose it under your description.' }), make('button', { type: 'button', className: 'line', textContent: 'Add a LoRA', onclick: openAdd })))
    return
  }
  $('models').style.setProperty('--count', loras.length)
  $('models').replaceChildren(...loras.flatMap(lora => {
    const row = entry(lora.file, lora === shown, () => { viewedLora = lora.file; drawModels() }, loraLogo(), lora.name, make('small', { textContent: usedLora() === lora ? 'In use' : fitsModel(lora) ? '' : `Not for ${model().name}` }), amount(lora.size))
    return lora === shown ? [row, loraCard(lora)] : [row]
  }))
}
// The card about one model: what it is good at, what it takes, and the one thing to do with it.
function modelCard(item) {
  const { download } = state, action = make('div', { className: 'do' }), words = make('div', { className: 'words' }, make('p', { className: 'rule' }, licence(item)), ...(item.fit?.note ? [make('p', { className: 'rule', textContent: item.fit.note })] : []))
  const button = (label, run, style = 'go') => { const node = make('button', { type: 'button', className: style, textContent: label, onclick: guard(run) }); node.dataset.focus = item.id; action.append(node) }
  if (download?.modelId === item.id) {
    button('Pause download', () => post('download/cancel'), 'line')
    action.append(make('progress', { id: 'bar', max: 1 }), make('div', { className: 'pace' }, make('b', { id: 'done' }), make('span', { id: 'speed' })), make('small', { id: 'amount' }))
  } else if (item.problem) {
    words.append(make('p', { className: 'bad', textContent: item.problem }))
  } else if (!item.installed) {
    // A paused download says how far it got and goes on from there.
    if (item.have) words.append(make('small', { className: 'got', textContent: `Paused at ${percent(item.have / item.toDownload)}, ${amount(item.have)} of ${gigabytes(item.toDownload)}` }))
    button(getLabel(item, 'Download now'), async () => { await post('settings', { modelId: item.id }); await post('download', { modelId: item.id }) })
  } else if (item.id === state.settings.modelId) {
    words.append(make('small', { id: 'memory' }))
    button('', () => state.loaded === item.id ? askUnload() : post('settings', { modelId: item.id }))
    action.lastChild.id = 'power'
  } else button('Use this', () => useModel(item))
  if (item.from) {
    words.append(make('p', { className: 'rule where', textContent: `Used from ${item.from}` }))
    button('Remove from list', () => ask(`Remove ${item.name} from the list?`, 'The file stays where it is on your computer.', 'Keep it', 'Remove', () => post('models/remove-file', { id: item.id })), 'line')
  }
  return make('article', { className: 'model panel', id: 'model-card' }, make('div', { className: 'face' }, logo(item), ...(best(item) ? [make('span', { className: 'tip', textContent: 'Recommended' })] : [])), make('h3', { textContent: item.name }), make('p', { className: 'gist', textContent: item.summary }), facts(item), make('div', { className: 'foot' }, words, action))
}
function drawModels() {
  const { download, models, loaded, loading } = state
  const named = id => models.find(item => item.id === id), chosen = named(state.settings.modelId)
  // The list opens on the downloaded model in use, or on the recommended one before the first download, until another one is tapped.
  const shown = named(viewed) || (chosen?.installed ? chosen : models.find(item => item.installed)) || models.find(best) || chosen || models[0]
  const key = JSON.stringify([kind, ...(kind === 'loras' ? [state.loras, viewedLora, form.lora, form.strength] : []), models, state.settings.modelId, download?.modelId, download?.phase, !!download, loaded, loading?.modelId, shown?.id])
  if (key !== modelsKey) {
    modelsKey = key
    const focus = document.activeElement?.dataset?.focus
    $('model-count').textContent = models.length
    $('lora-count').textContent = state.loras.length || ''
    $('models').style.setProperty('--count', models.length)
    if (kind === 'loras') drawLoras()
    else $('models').replaceChildren(...models.flatMap(item => {
      const open = item === shown, getting = download?.modelId === item.id
      const row = entry(item.id, open, () => { viewed = item.id; drawModels() }, logo(item), item.name, make('small', { id: getting ? 'got-part' : '', textContent: getting ? 'Downloading' : loading?.modelId === item.id ? 'Loading' : loaded === item.id ? 'Loaded now' : !item.installed && item.have ? 'Download paused' : best(item) ? 'Recommended' : item.custom ? 'Your own file' : '' }), item.size ? gigabytes(item.size) : '')
      return open ? [row, modelCard(item)] : [row]
    }))
    if (focus) [...document.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === focus)?.focus()
  }
  if (download && $('got-part')) $('got-part').textContent = `Downloading ${percent(download.done / download.total)}`
  drawPower()
  const adding = download?.modelId.startsWith('link:')
  $('adding').hidden = !adding
  if (adding) {
    $('adding-name').textContent = download.name
    $('adding-amount').textContent = download.phase === 'checking' ? 'Checking what is already here' : download.phase === 'waiting' ? 'Connection lost. Trying again' : `${amount(download.done)} of ${amount(download.total)}${download.rate > 1e5 ? `, about ${spoken((download.total - download.done) / download.rate)} left` : ''}`
    $('adding-bar').value = download.done / download.total
  }
  if (download && $('bar')) {
    $('bar').value = download.done / download.total
    // The speed needs a few moments to settle, so it stays out until something arrives.
    const checking = download.phase === 'checking', moving = !checking && download.rate > 1e4
    $('done').textContent = percent(download.done / download.total)
    $('speed').textContent = moving ? `${(download.rate / 1e6).toFixed(download.rate < 1e7 ? 1 : 0)} MB/s` : ''
    $('amount').textContent = checking ? 'Checking what is already here' : download.phase === 'waiting' ? `Connection lost at ${amount(download.done)}. Trying again` : `${amount(download.done)} of ${gigabytes(download.total)}${download.rate > 1e5 ? `, about ${spoken((download.total - download.done) / download.rate)} left` : ''}`
  }
}

// ── Tips ──

// Each tip lights up one part of the screen. A part that is not on the screen right now is left out.
const allTips = () => [
  ['#form', 'Write your picture here', model().installed ? 'Describe what you want to see, then press Make it.' : 'Describe what you want to see. Download a model first, and it is made on this computer.'],
  [newCard.querySelector('.ask').hidden ? '#add-photo' : '.ask', 'Start from a photo', 'Add your own photo and say what to change.'],
  ['#see-all', 'Find every picture', 'The Library keeps all you have made.'],
  ['#more', 'Make it yours', 'Settings has the theme, the pictures folder and how many to make.'],
  ['#loaded', 'Change the model', model().installed ? 'See which ones suit your computer.' : 'Start here. The one that suits your computer is marked Recommended.'],
]
const tour = $('tour')
let tips = [], tipAt = 0
const onScreen = selector => { const node = document.querySelector(selector); return !!node?.getClientRects().length && getComputedStyle(node).visibility !== 'hidden' }
function startTips() {
  if (tour.open || $('sure').open) return
  centreCard = null; drawDeck()
  tips = allTips().filter(([selector]) => onScreen(selector))
  if (!tips.length) return
  tipAt = 0
  tour.classList.add('fresh')
  tour.showModal()
  showTip()
  followTip()
  requestAnimationFrame(() => requestAnimationFrame(() => tour.classList.remove('fresh')))
}
function showTip() {
  const [, title, text] = tips[tipAt], last = tipAt === tips.length - 1
  $('tip-place').textContent = `${tipAt + 1} of ${tips.length}`; $('tip-title').textContent = title; $('tip-text').textContent = text
  $('tip-next').textContent = !last ? 'Next' : !model().installed ? 'Choose a model' : 'Done'
  $('tip-skip').hidden = last
  document.querySelector(tips[tipAt][0]).scrollIntoView({ block: 'nearest' })
  placeTip()
  $('tip-next').focus()
}
function placeTip() {
  const node = document.querySelector(tips[tipAt][0]), box = node.getBoundingClientRect(), card = $('tip-card'), edge = 6, gap = 22, side = 16
  const radius = parseFloat(getComputedStyle(node).borderTopLeftRadius) || 14
  Object.assign($('spot').style, { left: `${box.left - edge}px`, top: `${box.top - edge}px`, width: `${box.width + edge * 2}px`, height: `${box.height + edge * 2}px`, borderRadius: `${Math.min(radius, box.height / 2) + edge}px` })
  const middle = box.left + box.width / 2, left = Math.max(side, Math.min(innerWidth - side - card.offsetWidth, middle - card.offsetWidth / 2))
  const below = innerHeight - box.bottom > card.offsetHeight + gap + side, above = box.top > card.offsetHeight + gap + side
  card.dataset.at = below ? 'below' : above ? 'above' : 'over'
  card.style.left = `${left}px`
  card.style.top = `${below ? box.bottom + gap : above ? box.top - gap - card.offsetHeight : Math.max(side, innerHeight - side - card.offsetHeight)}px`
  card.style.setProperty('--tip', `${Math.max(28, Math.min(card.offsetWidth - 28, middle - left))}px`)
}
// The top bar moves when a model finishes loading, so the light follows its part of the screen.
let tipSpot = ''
function followTip() {
  if (!tour.open) return
  if (!onScreen(tips[tipAt][0])) return nextTip(), followTip()
  const { left, top, width, height } = document.querySelector(tips[tipAt][0]).getBoundingClientRect(), now = [left, top, width, height].join()
  if (now !== tipSpot) { tipSpot = now; placeTip() }
  requestAnimationFrame(followTip)
}
const nextTip = () => { if (++tipAt < tips.length) return showTip(); const choose = !model().installed; tour.close(); if (choose) setPage('models') }

let toastTimer = 0
function showToast(ms, ...content) {
  clearTimeout(toastTimer)
  $('toast').replaceChildren(...content)
  $('toast').hidden = false
  toastTimer = setTimeout(() => { $('toast').hidden = true }, ms)
}
function showNotice(message) {
  if (message && body.dataset.page !== 'words') return showToast(9000, message)
  $('notice').textContent = message; $('notice').hidden = !message; if (message && body.dataset.view === 'picture') setView('write'); fit()
}

// ── Pictures ──

async function makeThumb(image) {
  const full = new Image()
  full.src = `/images/${image.file}`
  await full.decode()
  const { naturalWidth: w, naturalHeight: h } = full, scale = Math.min(1, 800 / w, 900 / h)
  const canvas = make('canvas', { width: Math.round(w * scale), height: Math.round(h * scale) })
  const context = canvas.getContext('2d')
  context.imageSmoothingQuality = 'high'
  context.drawImage(full, 0, 0, canvas.width, canvas.height)
  const data = canvas.toDataURL('image/webp', .78)
  // A browser that cannot write WebP gives a much larger PNG, so it keeps using the full picture.
  if (!data.startsWith('data:image/webp') || data.length > 390000) return
  await post('images/thumb', { file: image.file, data })
  image.thumb = true
}

const dots = new WeakMap()
let centred = null
function drawRail() {
  const row = $('row')
  $('rail').hidden = !images.length
  $('place').textContent = `${images.indexOf(shown) + 1} of ${images.length}`
  const nodes = images.map(image => {
    if (!dots.has(image)) dots.set(image, make('button', { type: 'button', title: image.prompt, ariaLabel: `Show: ${image.prompt}`, onclick: () => openImage(image) }, make('img', { loading: 'lazy', src: small(image), alt: '' })))
    const node = dots.get(image)
    // One Tab stop for all of them. The arrow keys move between them.
    node.tabIndex = image === shown ? 0 : -1
    if (image === shown) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current')
    return node
  })
  const wanted = new Set(nodes)
  for (const node of [...row.children]) if (!wanted.has(node)) node.remove()
  nodes.forEach((node, index) => { if (row.children[index] !== node) row.insertBefore(node, row.children[index] || null) })
  if (centred !== shown) centre()
  drawLatest()
  drawDeck()
}
// The newest pictures, shown in Settings beside the folder they are saved in.
function drawLatest() {
  $('latest').hidden = !images.length
  $('latest').replaceChildren(...images.slice(0, 4).map(image => make('button', { type: 'button', title: image.prompt, ariaLabel: `Show: ${image.prompt}`, onclick: () => openImage(image) }, make('img', { src: small(image), alt: '' }))))
}
// Keeps the open picture in sight among the small ones.
function centre() {
  const row = $('row'), node = dots.get(shown)
  centred = shown
  if (!node?.isConnected) return
  const box = row.getBoundingClientRect(), place = node.getBoundingClientRect()
  if (place.top < box.top || place.bottom > box.bottom) row.scrollTop += place.top - box.top - (box.height - place.height) / 2
  if (place.left < box.left || place.right > box.right) row.scrollLeft += place.left - box.left - (box.width - place.width) / 2
}

const tiles = new WeakMap(), picked = new Set()
let lastPicked = null
function tileFor(image) {
  if (tiles.has(image)) return tiles.get(image)
  const words = image.prompt || image.file
  const view = make('img', { alt: '', loading: 'lazy', decoding: 'async' })
  const node = make('div', { className: 'tile' },
    make('button', { type: 'button', className: 'show', ariaLabel: `Show: ${words}`, onclick: event => picked.size ? pick(image, !picked.has(image), event.shiftKey) : openImage(image) }, view),
    make('label', { className: 'pick' }, make('input', { type: 'checkbox', ariaLabel: `Select: ${words}`, onclick: event => pick(image, event.target.checked, event.shiftKey) })),
    make('div', { className: 'tag' }, make('b', { textContent: words }), make('time', {}), make('div', {},
      make('button', { type: 'button', className: 'change', textContent: 'Edit this', onclick: guard(() => editImage(image)) }),
      make('a', { textContent: 'Save', href: `/images/${image.file}`, download: image.file }),
      make('button', { type: 'button', textContent: 'Delete', onclick: guard(() => removeImage(image)) }))))
  tiles.set(image, node)
  return node
}
function matches() {
  const words = $('find').value.toLowerCase().split(/\s+/).filter(Boolean)
  return images.filter(image => { const text = (image.prompt || image.file).toLowerCase(); return words.every(word => text.includes(word)) })
}
const since = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
function ago(date) {
  const minutes = (Date.now() - date) / 6e4
  if (minutes < 1) return 'Just now'
  if (minutes < 60) return since.format(-Math.floor(minutes), 'minute')
  if (minutes < 1440) return since.format(-Math.floor(minutes / 60), 'hour')
  if (minutes < 43200) return since.format(-Math.floor(minutes / 1440), 'day')
  return date.toLocaleDateString('en', { day: 'numeric', month: 'short', year: 'numeric' })
}
function setLayout(layout) {
  body.dataset.layout = layout
  localStorage.setItem('layout', layout)
  for (const button of document.querySelectorAll('.layouts button')) button.ariaPressed = button.dataset.layout === layout
  drawAll()
}
function drawAll() {
  if (body.dataset.page !== 'all') return
  const wall = $('all'), list = matches(), nodes = new Set(list.map(tileFor))
  $('total').textContent = !images.length ? 'No pictures yet' : images.length === 1 ? '1 picture' : `${images.length} pictures, newest first`
  $('found').textContent = $('find').value.trim() ? `${list.length} of ${images.length}` : ''
  for (const node of [...wall.children]) if (!nodes.has(node)) node.remove()
  list.forEach((image, index) => { const node = tileFor(image); if (wall.children[index] !== node) wall.insertBefore(node, wall.children[index] || null) })
  $('heads').hidden = !list.length
  drawPicked()
  if (!list.length) return wall.append(make('p', { textContent: images.length ? 'No pictures with those words.' : 'Pictures you make appear here.' }))
  const { clientWidth, clientHeight } = wall.firstChild.querySelector('img')
  for (const image of list) {
    const view = tileFor(image).querySelector('img'), time = tileFor(image).querySelector('time'), made = new Date(image.created)
    if (image.created && !isNaN(made)) Object.assign(time, { textContent: ago(made), dateTime: image.created, title: made.toLocaleString() })
    // Cards crop wide pictures, which enlarges them. The full picture is used where the small copy would look soft.
    const wide = Math.max(clientWidth, clientHeight * (image.width || 1) / (image.height || 1)) * devicePixelRatio
    if (wide > 1200) { if (!view.src.includes('/images/')) view.src = `/images/${image.file}` } else if (!view.src) view.src = small(image)
  }
}

async function openImage(image, lift = true) {
  shown = image
  if (lift) centreCard = image
  $('caption').textContent = image.prompt || image.file
  $('facts').textContent = [image.width && `${image.width} × ${image.height}`, image.modelName, image.lora?.name].filter(Boolean).join(', ')
  $('save').href = `/images/${image.file}`
  $('save').download = image.file
  picture.alt = image.prompt || ''
  drawRail()
  await showPicture(`/images/${image.file}`)
  if (lift && shown === image) { body.dataset.page = 'words'; setView('picture'); $('viewer').focus({ preventScroll: true }) }
}

function readPhoto(blob) {
  return createImageBitmap(blob).then(bitmap => {
    const scale = Math.min(1, 1536 / Math.max(bitmap.width, bitmap.height))
    const canvas = make('canvas', { width: Math.round(bitmap.width * scale), height: Math.round(bitmap.height * scale) })
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return { url: canvas.toDataURL(blob.type === 'image/png' ? 'image/png' : 'image/jpeg', .93), width: canvas.width, height: canvas.height }
  }, () => { throw new Error('That file is not a picture this browser can open. Use PNG, JPEG or WebP.') })
}
async function addPhotos(files) {
  const limit = model()?.maxPhotos || 0
  if (!limit) throw new Error(`${model()?.name || 'This model'} cannot start from a photo. Choose another model.`)
  for (const file of files) {
    if (photos.length >= limit) throw new Error(`Use up to ${limit} photos.`)
    photos.push(await readPhoto(file))
  }
  form.shape = 'photo'
  if (body.dataset.view !== 'write' || body.dataset.page !== 'words') { body.dataset.page = 'words'; setView('write') }
  showNotice('')
  centreCard = null
  drawPhotos()
}
function drawPhotos() {
  $('photos').replaceChildren(...photos.map((photo, index) => {
    const node = make('button', { type: 'button', title: 'Remove this photo', ariaLabel: `Remove photo ${index + 1}`, onclick: () => { photos.splice(index, 1); drawPhotos(); focusPrompt() } })
    node.style.backgroundImage = `url("${photo.url}")`
    return node
  }))
  drawControls(); fit(); drawDeck()
}

function sizeFor() {
  const current = model(), scale = current.baseSize / 1024, step = current.multiple
  let [, width, height] = SHAPES[form.shape] || []
  if (form.shape === 'photo') {
    const ratio = Math.min(2.5, Math.max(.4, photos[0].width / photos[0].height))
    width = 1024 * Math.sqrt(ratio); height = 1024 / Math.sqrt(ratio)
  }
  const snap = value => Math.round(value * scale / step) * step
  return { width: snap(width), height: snap(height) }
}

const submit = guard(async event => {
  event?.preventDefault()
  if (state.job) return post('cancel', { id: state.job.id })
  if (!model().installed) return setPage('models')
  if (!prompt.value.trim()) { prompt.focus(); throw new Error(photos.length ? 'Say what to change first.' : 'Say what you want to see first.') }
  showNotice('')
  awaited = form.count; finished = ''
  centreCard = null
  drawDeck()
  await post('generate', { modelId: model().id, prompt: prompt.value, mode: form.mode, count: form.count, steps: form.steps, seed: form.seed, ...sizeFor(), photos: photos.map(photo => photo.url), lora: usedLora() ? { file: form.lora, strength: form.strength } : null })
})

// ── Events ──

$('form').addEventListener('submit', submit)
prompt.addEventListener('input', () => { fit(); saveDraft(); if (!$('notice').hidden) showNotice('') })
// Enter makes the picture. Shift and Enter starts a new line.
prompt.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey && !event.isComposing && !event.metaKey && !event.ctrlKey) { event.preventDefault(); if (!state?.job) submit() } })
let from = null, wheeled = 0
deck.addEventListener('pointerdown', event => { from = event.clientX; dragged = false })
addEventListener('pointerup', event => { if (from !== null && Math.abs(event.clientX - from) > 45) { dragged = true; moveDeck(event.clientX < from ? 1 : -1); setTimeout(() => { dragged = false }) } from = null })
addEventListener('pointercancel', () => { from = null })
deck.addEventListener('wheel', event => {
  const by = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY
  if (event.ctrlKey || Math.abs(by) < 12 || Date.now() - wheeled < 380) return
  wheeled = Date.now(); moveDeck(by > 0 ? 1 : -1)
}, { passive: true })
new ResizeObserver(() => { body.classList.add('still'); drawDeck(); requestAnimationFrame(() => body.classList.remove('still')) }).observe(deck)
$('see-all').onclick = () => setPage('all')
// However far along the row you are, this rolls back to the first card. On a touch screen it leaves the keyboard closed.
$('to-new').onclick = () => { rollHome(); if (matchMedia('(pointer: fine)').matches) prompt.focus(); else newCard.focus({ preventScroll: true }) }
$('model').onclick = () => setPage('models')
$('load').onclick = guard(() => post('settings', { modelId: model().id }))
$('unload').onclick = askUnload
$('sure').onclose = guard(async () => { if ($('sure').returnValue === 'yes') await agreed() })
$('sure').onclick = event => { if (event.target === $('sure')) $('sure').close('') }
$('more').onclick = () => setPage('settings')
$('tip-next').onclick = nextTip
$('tip-skip').onclick = () => tour.close()
// Finished, skipped or closed with Esc: they do not come back.
tour.onclose = () => { post('settings', { tipsSeen: true }).catch(() => {}) }
for (const button of document.querySelectorAll('.layouts button')) button.onclick = () => setLayout(button.dataset.layout)
setLayout(localStorage.getItem('layout') === 'list' ? 'list' : 'cards')
$('back').onclick = $('leave').onclick = goBack
$('every').onclick = () => setPage('all')
$('add-photo').onclick = () => $('photo-file').click()
$('photo-file').onchange = guard(async event => { const files = [...event.target.files]; event.target.value = ''; await addPhotos(files) })
$('tune').onclick = guard(async () => { await post('tune', { modelId: model().id }) })
// Settings has no place for a notice, so these problems are shown as a message.
const say = action => async () => { try { await action() } catch (error) { showToast(7000, error.message) } }
$('open-folder').onclick = say(() => post('open-pictures'))
const openFolder = route => say(async () => { await post(`${route}/open-folder`); wentTo = route; cameBack = false })
function openAdd() {
  const lora = kind === 'loras'
  $('add-title').textContent = lora ? 'Add a LoRA' : 'Add a model'
  $('add-text').textContent = lora ? 'A .safetensors file made for the model you use.' : 'A Stable Diffusion file, such as dreamshaper_8.safetensors.'
  $('add-from').textContent = `From Hugging Face or Civitai, to a ${lora ? '.safetensors' : '.safetensors or .gguf'} file`
  $('add-how').textContent = lora ? 'Copied into the app' : 'Used from where it is, without copying'
  $('add-box').showModal()
}
$('add').onclick = openAdd
$('add-close').onclick = () => $('add-box').close()
$('add-box').onclick = event => { if (event.target === $('add-box')) $('add-box').close() }
for (const button of document.querySelectorAll('[data-kind]')) button.onclick = () => setKind(button.dataset.kind)
$('add-folder').onclick = () => { $('add-box').close(); openFolder(kind)() }
$('add-file').onclick = say(async () => {
  $('add-box').close()
  showToast(7000, 'Choose the file in the window that opens.')
  if ((await post('models/add-file')).name) await lookForFiles()
  else $('toast').hidden = true
})
$('adding-stop').onclick = say(async () => { await post('download/cancel'); showToast(7000, 'Download stopped. Add the same link again to continue it.') })
// A link is checked first. Then the same button downloads what was found.
let ready = null
function resetLink() { ready = null; $('link-bad').hidden = $('link-facts').hidden = true; $('link-go').textContent = 'Check link' }
$('add-link').onclick = () => {
  const lora = kind === 'loras'
  $('link-title').textContent = lora ? 'Add a LoRA from a link' : 'Add a model from a link'
  $('link-text').textContent = lora ? 'Paste the download link of one .safetensors file, made for a model you use.' : 'Paste the download link of one .safetensors or .gguf file: a complete Stable Diffusion 1.5, 2 or XL model.'
  $('link-sample').textContent = lora ? 'anime_style.safetensors' : 'dreamshaper_8.safetensors'
  $('add-box').close(); $('link-url').value = ''; resetLink(); $('link').showModal(); $('link-url').focus()
}
$('link').onclick = event => { if (event.target === $('link')) $('link').close() }
$('link-no').onclick = () => $('link').close()
$('link-url').oninput = resetLink
$('link-form').onsubmit = async event => {
  event.preventDefault()
  const button = $('link-go'), url = $('link-url').value
  button.disabled = true; $('link-bad').hidden = true
  try {
    if (ready) { await post('link/download', { url: ready.url }); $('link').close(); return }
    button.textContent = 'Checking'
    const found = await post('link/check', { url })
    if ($('link-url').value !== url) return
    ready = found
    $('link-facts').replaceChildren(...[['File', found.file], ['Type', found.label], ['Size', amount(found.size)], ['From', found.site]].map(([name, value]) => make('div', {}, make('dt', { textContent: name }), make('dd', { textContent: value }))))
    $('link-facts').hidden = false
  } catch (error) { $('link-bad').textContent = error.message; $('link-bad').hidden = false } finally { button.disabled = false; button.textContent = ready ? 'Download' : 'Check link' }
}
$('lora').onclick = () => { $('loras').showModal(); drawLora() }
$('loras').onclick = event => { if (event.target === $('loras')) $('loras').close() }
$('lora-range').oninput = () => { form.strength = Number($('lora-range').value); $('lora-amount').textContent = `${Math.round(form.strength * 100)}%`; saveDraft() }
$('new-version').onclick = () => ask(`Version ${state.update.version} is available`, `${state.update.news} To update: download the ZIP from GitHub, close this app, then copy the new files over this folder and choose Replace. Your models, pictures and settings stay.`.trim(), 'Not now', 'Open GitHub', () => { open('https://github.com/techjarves/Portable-Image-Studio', '_blank', 'noreferrer') })
// While the Models screen is open, a model or LoRA file put in its folder shows up by itself. Other screens look when the person comes back to the app.
// Coming back from a folder gets one answer, also when there is nothing new.
let own = null, looking = false, wentTo = '', cameBack = false
async function lookForFiles() {
  if (!state || looking || document.hidden) return
  looking = true
  own ||= new Set([...state.models.filter(item => item.custom).map(item => item.id), ...state.loras.map(item => item.file)])
  try {
    const answering = cameBack && wentTo, now = await post('models/look'), isNew = item => !own.has(item.id)
    const models = now.own.filter(isNew), loras = now.loras.filter(isNew), found = [...models, ...loras]
    own = new Set([...now.own, ...now.loras].map(item => item.id))
    if (models.length) { viewed = models[0].id; setKind('models') } else if (loras.length) { viewedLora = loras[0].id; setKind('loras') }
    if (found.length) showToast(7000, found.length > 1 ? `${found.length} files were added.` : models.length ? `${found[0].name} was added.` : `${found[0].name} was added.${body.dataset.page === 'models' ? '' : ' Choose it under your description.'}`)
    else if (answering) showToast(7000, now.copying ? 'A file is still being copied. It shows up here when it is done.' : `No new ${wentTo === 'loras' ? 'LoRA' : 'model'} found.`)
    if (found.length || answering) { wentTo = ''; cameBack = false }
  } catch { /* The next look tries again. */ } finally { looking = false }
}
setInterval(() => { if (body.dataset.page === 'models') lookForFiles() }, 2000)
addEventListener('focus', () => { cameBack = !!wentTo; lookForFiles() })
async function useFolder(route) {
  const before = state.pictures.chosen
  await post(`pictures/${route}`)
  const known = new Map(images.map(image => [image.file, image]))
  images = (await (await fetch('/api/images')).json()).map(image => known.get(image.file) || image)
  if (!images.includes(shown)) shown = images[0] || null
  if (!images.includes(centreCard)) centreCard = null
  drawNew(); drawRail()
  const { pictures } = await (await fetch('/api/state')).json()
  if (pictures.chosen !== before) showToast(7000, pictures.chosen ? 'New pictures will be saved there. Your earlier pictures stay where they are.' : 'New pictures will be saved in the outputs folder.')
  for (const image of images.slice(0, 200)) if (!image.thumb) await makeThumb(image).catch(() => {})
}
$('change-folder').onclick = say(async () => {
  const button = $('change-folder')
  button.disabled = true; button.textContent = 'Choose in the window'
  try { await useFolder('choose') } finally { button.disabled = false; button.textContent = 'Change folder' }
})
$('reset-folder').onclick = say(() => useFolder('reset'))
for (const id of ['steps', 'seed']) { $(id).value = form[id]; $(id).oninput = () => { $(id).value = $(id).value.replace(/\D/g, ''); form[id] = $(id).value; saveDraft() } }
$('again').onclick = $('pull').onclick = () => { if (shown?.prompt) { prompt.value = shown.prompt; saveDraft() } setView('write'); fit(); prompt.setSelectionRange(prompt.value.length, prompt.value.length) }
async function editImage(image) { photos = []; prompt.value = ''; saveDraft(); await addPhotos([await (await fetch(`/images/${image.file}`)).blob()]) }
const removeImage = image => removeImages([image])
async function removeImages(list) {
  const index = images.indexOf(list[0]), fromAll = body.dataset.page === 'all', order = new Map(images.map((image, place) => [image, place])), gone = []
  let failure = null
  for (const image of list) try { await post('images/delete', { file: image.file }); gone.push(image) } catch (error) { failure = error; break }
  if (!gone.length) throw failure
  images = images.filter(image => !gone.includes(image))
  for (const image of gone) picked.delete(image)
  const next = images[Math.min(index, images.length - 1)]
  if (!gone.includes(shown)) drawRail()
  else if (next) await openImage(next, !fromAll)
  else { shown = null; drawRail(); if (!fromAll) setView('write') }
  if (fromAll) { drawAll(); $('find').focus({ preventScroll: true }) }
  const words = gone.length === 1 ? 'Picture deleted.' : `${gone.length} pictures deleted.`
  showToast(9000, failure ? `${words} The rest could not be deleted.` : words, make('button', { type: 'button', className: 'text', textContent: 'Undo', onclick: guard(async () => {
    $('toast').hidden = true
    try {
      for (const image of gone) { await post('images/restore', { file: image.file }); images.push(image) }
    } finally {
      // Back to where they were. Pictures made since then stay in front.
      images.sort((a, b) => (order.get(a) ?? -1) - (order.get(b) ?? -1))
      drawRail(); drawAll()
    }
    if (body.dataset.page !== 'all') await openImage(gone[0]); else if (!shown) await openImage(gone[0], false)
  }) }))
}

// ── Selecting several pictures ──

function pick(image, on, range) {
  const list = matches(), from = list.indexOf(lastPicked), to = list.indexOf(image)
  for (const item of range && from >= 0 ? list.slice(Math.min(from, to), Math.max(from, to) + 1) : [image]) picked[on ? 'add' : 'delete'](item)
  lastPicked = image
  drawPicked()
}
function pickAll(on) { picked.clear(); if (on) for (const image of matches()) picked.add(image); drawPicked() }
function drawPicked() {
  const list = matches(), all = list.length > 0 && picked.size === list.length
  body.toggleAttribute('data-picking', picked.size > 0)
  for (const image of list) { const node = tileFor(image); node.classList.toggle('on', picked.has(image)); node.querySelector('input').checked = picked.has(image) }
  $('picked').hidden = !picked.size
  $('picked-count').textContent = `${picked.size} selected`
  $('picked-all').hidden = all
  $('pick-all').checked = all; $('pick-all').indeterminate = picked.size > 0 && !all
}
$('pick-all').onchange = () => pickAll($('pick-all').checked)
$('picked-all').onclick = () => { pickAll(true); $('picked-save').focus() }
$('picked-none').onclick = () => { pickAll(false); $('find').focus({ preventScroll: true }) }
$('picked-delete').onclick = say(() => removeImages(matches().filter(image => picked.has(image))))
$('picked-save').onclick = say(async () => {
  const files = matches().filter(image => picked.has(image)).map(image => image.file), link = make('a', { download: files[0], href: `/images/${files[0]}` })
  if (files.length === 1) return link.click()
  $('picked-save').disabled = true
  try {
    const response = await fetch('/api/images/zip', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) }).catch(() => { throw new Error('The app has stopped. Start it again with the launcher.') })
    if (!response.ok) throw new Error((await response.json()).error)
    link.href = URL.createObjectURL(await response.blob())
    link.download = `${files.length} pictures.zip`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 60000)
  } finally { $('picked-save').disabled = false }
})
$('edit').onclick = guard(() => editImage(shown))
$('remove').onclick = guard(() => removeImage(shown))
$('find').closest('.page').addEventListener('scroll', event => { if (body.dataset.page === 'all') allTop = event.target.scrollTop }, { passive: true })
$('find').addEventListener('input', () => { drawAll(); $('find').closest('.page').scrollTop = 0 })
$('find').addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); const [first] = matches(); if (first && $('find').value.trim()) openImage(first) }
  // The first Esc clears the words, the next one leaves the page.
  if (event.key === 'Escape' && $('find').value) { event.stopPropagation(); $('find').value = ''; drawAll() }
})

addEventListener('keydown', event => {
  if (tour.open) {
    if (event.key === 'ArrowRight') nextTip()
    if (event.key === 'ArrowLeft' && tipAt) { tipAt--; showTip() }
    return
  }
  if ($('sure').open) return
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && body.dataset.page === 'words' && body.dataset.view === 'write' && !state?.job) { event.preventDefault(); submit() }
  if (event.key === 'Escape' && picked.size) return $('picked-none').click()
  if (event.key === 'Escape') { if (screenNow() !== 'words') goBack(); else if (shown && !state?.job) { setView('picture'); $('viewer').focus() } }
  // With nothing written yet, the arrow keys move the cards even while the box is focused.
  if (body.dataset.view === 'write' && body.dataset.page === 'words' && /^Arrow(Left|Right)$/.test(event.key) && (document.activeElement !== prompt || !prompt.value)) { event.preventDefault(); moveDeck(event.key === 'ArrowRight' ? 1 : -1) }
  else if (body.dataset.view === 'picture' && event.key.startsWith('Arrow')) {
    const columns = getComputedStyle($('row')).gridTemplateColumns.split(' ').length, by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key]
    const next = images[images.indexOf(shown) + by]
    event.preventDefault()
    if (next) openImage(next)
  }
})
let depth = 0
const hasFiles = event => event.dataTransfer?.types.includes('Files')
addEventListener('dragenter', event => { if (hasFiles(event)) { depth++; body.classList.add('dragging') } })
addEventListener('dragleave', event => { if (hasFiles(event) && --depth <= 0) { depth = 0; body.classList.remove('dragging') } })
addEventListener('dragover', event => { if (hasFiles(event)) event.preventDefault() })
addEventListener('drop', guard(async event => { if (!hasFiles(event)) return; event.preventDefault(); depth = 0; body.classList.remove('dragging'); await addPhotos([...event.dataTransfer.files]) }))
addEventListener('paste', guard(async event => { const files = [...event.clipboardData.files].filter(file => file.type.startsWith('image/')); if (files.length) { event.preventDefault(); await addPhotos(files) } }))

const darkQuery = matchMedia('(prefers-color-scheme: dark)')
function applyMode() {
  const theme = state?.settings.theme || 'system'
  const mode = theme === 'system' ? (darkQuery.matches ? 'dark' : 'light') : theme
  if (root.dataset.mode === mode) return
  root.dataset.mode = mode
}
darkQuery.addEventListener('change', applyMode)
addEventListener('resize', () => { body.classList.add('still'); layout(); fit(); centre(); requestAnimationFrame(() => body.classList.remove('still')) })

function connect() {
  const events = new EventSource('/api/events')
  events.addEventListener('state', event => {
    const before = state
    state = JSON.parse(event.data)
    clock = Date.now() - state.now
    applyMode(); drawControls(); drawModels()
    const { notice } = state
    if (notice && JSON.stringify(notice) !== JSON.stringify(before?.notice)) {
      // Old news after a refresh, so it only shows when it has just happened.
      if (notice.kind === 'tuned') before && showToast(7000, `Fastest settings saved: ${spoken(notice.ms / 1000)} a picture.`); else { if (body.dataset.page !== 'words') setPage('words'); showNotice(notice.message) }
    } else if (before?.notice && !notice && !$('notice').hidden) showNotice('')
    // A stopped picture leaves its unfinished preview behind.
    if (before?.job && !state.job && activePreview && !arriving) { activePreview = null; drawNew() }
  })
  events.addEventListener('preview', event => {
    const { id, image } = JSON.parse(event.data)
    showPreview(id, image)
  })
  events.addEventListener('image', async event => {
    const image = JSON.parse(event.data)
    // The preview stays until the finished picture is ready to take its place.
    arriving++
    await cardFor(image).firstChild.decode().catch(() => {})
    arriving--; awaited--
    activePreview = null; finished = 'Your picture is ready.'
    images.unshift(image)
    body.classList.add('still')
    // With several pictures on the way, the card being made stays in the middle until the last one.
    if (!centreCard && awaited <= 0) centreCard = image
    drawNew()
    if (body.dataset.view === 'picture') drawRail(); else openImage(image, false)
    void deck.offsetWidth
    body.classList.remove('still')
    drawAll()
    makeThumb(image).catch(() => {})
  })
  events.onopen = () => { offline = false; tick() }
  events.onerror = () => { offline = true; tick() }
}

applyMode()
await document.fonts.load('500 17px Figtree')
images = await fetch('/api/images').then(response => response.json()).catch(() => [])
shown = images[0] || null
fit(); drawNew(); drawRail()
connect()
focusPrompt()
if (shown) await openImage(shown, false)
while (!state) await new Promise(resolve => setTimeout(resolve, 50))
if (!state.settings.tipsSeen && screenNow() === 'words' && !state.job) startTips()
for (const image of images.slice(0, 200)) if (!image.thumb) await makeThumb(image).catch(() => {})
