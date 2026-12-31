import { hueOf, pixels, veilFor } from './look.js'

const $ = id => document.getElementById(id)
const { body } = document
const root = document.documentElement
const prompt = $('prompt'), letters = $('letters'), picture = $('picture')
const FIRST = 'first.jpg'
const SHAPES = { square: ['Square', 1024, 1024], wide: ['Wide', 1344, 768], tall: ['Tall', 768, 1344] }
const store = JSON.parse(localStorage.getItem('draft') || '{}')
const form = { shape: 'wide', mode: '', count: 1, steps: '', seed: '', ...store.form }
let state = null, images = [], shown = null, photos = [], sample = null, sentPrompt = null, clock = 0, activePreview = null, statusText = '', offline = false

prompt.value = store.prompt || ''

async function post(route, data = {}) {
  let response
  try { response = await fetch(`/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) } catch { throw new Error('The app has stopped. Start it again with the launcher.') }
  const answer = await response.json()
  if (!response.ok) throw new Error(answer.error)
  return answer
}
const guard = action => async event => { try { await action(event) } catch (error) { showNotice(error.message) } }
const saveDraft = () => localStorage.setItem('draft', JSON.stringify({ prompt: prompt.value, form }))
const make = (tag, props = {}, ...children) => { const node = Object.assign(document.createElement(tag), props); node.append(...children); return node }
const gigabytes = bytes => `${(bytes / 1e9).toFixed(1)} GB`
const spoken = seconds => seconds < 90 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.round(seconds / 60)} min`
const model = () => state?.models.find(item => item.id === state.settings.modelId) || state?.models[0]

// ── Picture, words and sheet ──

function layout() {
  const { naturalWidth: w, naturalHeight: h } = picture
  if (w) {
    const lifted = body.dataset.view === 'picture'
    const top = lifted ? $('strip').offsetHeight + 24 : 0, bottom = lifted ? (images.length ? innerHeight - $('rail').getBoundingClientRect().top + 8 : 24) : 0, side = lifted ? 24 : 0
    const width = innerWidth - side * 2, height = innerHeight - top - bottom
    const scale = lifted ? Math.min(width / w, height / h) : Math.max(width / w, height / h)
    picture.style.transform = `translate(${side + (width - w * scale) / 2}px, ${top + (height - h * scale) / 2}px) scale(${scale})`
  }
}

function tint() {
  if (!sample) return
  // The bundled first picture keeps the plum sheet it was designed with.
  root.style.setProperty('--hue', picture.src.endsWith(FIRST) ? 0 : hueOf(sample))
  // Measured from the sheet, so the answer is the same while the sheet is lifted away.
  const area = prompt.getBoundingClientRect(), offset = $('sheet').getBoundingClientRect().top
  const small = parseFloat(root.style.getPropertyValue('--size')) < 30
  const words = veilFor(sample, { top: area.top - offset, bottom: area.height ? area.bottom - offset : innerHeight * .5 }, small ? 4.5 : 3.2)
  const title = veilFor(sample, { top: 0, bottom: innerHeight }, 4.5)
  for (const [name, value] of [['--veil', words.veil], ['--blend', words.blend], ['--title-veil', title.veil], ['--title-blend', title.blend]]) root.style.setProperty(name, value)
}

const calm = matchMedia('(prefers-reduced-motion: reduce)')

// ── Flights ──
// A picture travels between its circle and the big view, like Flutter's Hero: its place,
// size and corners change together, always filled by the picture. A flight is described by
// the middle (x, y), the size (w, h) and how round it is (1 is a circle).

const FLIGHT = 620
let onStage = null, out = null, fresh = null
const home = new Map()

// cubic-bezier(.4, 0, .2, 1)
function ease(t) {
  let low = 0, high = 1, k = t
  for (let i = 0; i < 14; i++) { k = (low + high) / 2; if (1.2 * k * (1 - k) ** 2 + .6 * k * k * (1 - k) + k ** 3 < t) low = k; else high = k }
  return 3 * k * k * (1 - k) + k ** 3
}
function place(node, { x, y, w, h, round }) {
  const { naturalWidth, naturalHeight } = node
  const scale = Math.max(w / naturalWidth, h / naturalHeight)
  node.style.transform = `translate(${x - naturalWidth * scale / 2}px, ${y - naturalHeight * scale / 2}px) scale(${scale})`
  node.style.clipPath = `inset(${(naturalHeight - h / scale) / 2}px ${(naturalWidth - w / scale) / 2}px round ${Math.min(w, h) / 2 * round / scale}px)`
}
function fly(node, from, target, done) {
  const start = performance.now(), flight = { node, state: from, live: true }
  node.className = 'flyer'
  if (node.parentNode !== $('air')) $('air').append(node)
  const frame = now => {
    if (!flight.live) return
    const time = Math.min(1, Math.max(0, now - start) / FLIGHT), to = target()
    // Sideways runs a little ahead of up and down, so the path is a curve.
    const part = ease(time), late = ease(time ** 1.25)
    const mix = (key, amount) => from[key] + (to[key] - from[key]) * amount
    flight.state = { x: mix('x', part), y: mix('y', late), w: mix('w', part), h: mix('h', part), round: mix('round', part) }
    place(node, flight.state)
    if (time < 1) requestAnimationFrame(frame); else { flight.live = false; done() }
  }
  frame(start)
  return flight
}
function inCircle(dot) {
  const box = dot.getBoundingClientRect(), row = $('row').getBoundingClientRect(), all = $('every').getBoundingClientRect()
  const size = Math.max(1, Math.min(box.width, box.height) - 8)
  // A circle that is scrolled out of sight is reached at the nearest end of the row.
  return { x: Math.min(row.right - 24, Math.max(all.width ? all.left + all.width / 2 : row.left + 24, box.left + box.width / 2)), y: box.top + box.height / 2, w: size, h: size, round: 1 }
}
const inBox = node => { const box = node.getBoundingClientRect(); return { x: box.left + box.width / 2, y: box.top + box.height / 2, w: box.width, h: box.height, round: 0 } }
const away = (image, gone) => dots.get(image)?.classList.toggle('away', gone)

function land() {
  if (out) { out.live = false; out.node.remove(); away(out.image, false); out = null }
  picture.style.visibility = picture.style.transition = ''
}
function sendHome(image, node, from) {
  away(image, true)
  home.set(image, fly(node, from, () => inCircle(dots.get(image)), () => { node.remove(); home.delete(image); away(image, false) }))
}
// Clears the big view just before the next picture takes its place.
function clearStage() {
  if (out) {
    const { image, node, state } = out
    out.live = false
    out = null
    if (dots.get(image)?.isConnected) sendHome(image, node, state); else node.remove()
  } else {
    const old = picture.cloneNode()
    old.removeAttribute('id'); old.alt = ''; old.decoding = 'sync'
    if (body.dataset.view === 'picture' && dots.get(onStage)?.isConnected) sendHome(onStage, old, inBox(picture))
    else {
      old.className = 'ghost'
      picture.before(old)
      old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: FLIGHT * .8, fill: 'forwards' }).onfinish = () => old.remove()
    }
  }
  picture.style.visibility = 'hidden'
  picture.style.transition = 'none'
}
function takeOff(image, node, from) {
  const back = home.get(image)
  if (back) { back.live = false; back.node.remove(); home.delete(image); from = back.state }
  away(image, true)
  out = fly(node, from, () => inBox(picture), land)
  out.image = image
}

let pictureTurn = 0
async function showPicture(url, soften = false, before = land) {
  const turn = ++pictureTurn
  const next = new Image()
  next.src = url
  try { await next.decode() } catch { return }
  if (turn !== pictureTurn) return
  if (soften) {
    // Previews are tiny. Enlarging in two steps keeps them smooth inside the letters.
    let source = next
    for (const width of [160, 640]) {
      const canvas = make('canvas', { width, height: Math.round(width * next.naturalHeight / next.naturalWidth) })
      const context = canvas.getContext('2d')
      context.imageSmoothingQuality = 'high'
      context.drawImage(source, 0, 0, canvas.width, canvas.height)
      source = canvas
    }
    url = source.toDataURL('image/jpeg', .85)
  }
  before()
  onStage = null
  picture.src = url
  await picture.decode().catch(() => {})
  if (turn !== pictureTurn) return
  root.style.setProperty('--shown', `url("${new URL(url, location.href)}")`)
  sample = pixels(picture)
  body.classList.add('still')
  layout(); tint()
  void picture.offsetWidth
  body.classList.remove('still')
  return next
}

function setView(view) {
  if (view === 'write') land()
  $('sheet').style.setProperty('--tall', `${$('sheet').offsetHeight}px`)
  body.dataset.view = view
  $('sheet').inert = view === 'picture'
  $('strip').inert = view !== 'picture'
  layout()
  if (view === 'write') { fit(); if (body.dataset.page === 'words') prompt.focus({ preventScroll: true }) }
}
function setPage(page) {
  body.dataset.page = page
  if (body.dataset.view !== 'write') setView('write')
  if (page === 'words') { fit(); prompt.focus({ preventScroll: true }) } else $('back').focus()
  if (page === 'all') drawAll()
}

const placeholder = () => photos.length ? 'say what to change' : 'say what you want to see'
function fit() {
  if (body.dataset.page !== 'words') return
  letters.classList.toggle('empty', !prompt.value)
  letters.textContent = (prompt.value || placeholder()) + '\u200b'
  const style = getComputedStyle(prompt)
  const room = prompt.clientHeight
  const width = prompt.clientWidth
  const ruler = make('div', { textContent: letters.textContent })
  ruler.style.cssText = `position:absolute;visibility:hidden;width:${width}px;font-family:${style.fontFamily};font-weight:900;line-height:1.1;letter-spacing:-.035em;white-space:pre-wrap;overflow-wrap:break-word`
  body.append(ruler)
  const words = letters.textContent.split(/\s+/)
  let low = 22, high = Math.min(180, innerWidth * .125)
  const fits = size => {
    ruler.style.fontSize = `${size}px`
    if (ruler.offsetHeight > room - size * .12) return false
    // Do not break a word in half just to be bigger.
    ruler.style.whiteSpace = 'nowrap'; ruler.style.width = 'max-content'
    const text = ruler.textContent
    const longest = words.reduce((a, b) => b.length > a.length ? b : a, '')
    ruler.textContent = longest
    const ok = longest.length > 24 || ruler.offsetWidth <= width
    ruler.textContent = text; ruler.style.whiteSpace = 'pre-wrap'; ruler.style.width = `${width}px`
    return ok
  }
  while (high - low > 1) { const middle = (low + high) / 2; if (fits(middle)) low = middle; else high = middle }
  ruler.remove()
  const small = parseFloat(root.style.getPropertyValue('--size')) < 30
  root.style.setProperty('--size', `${Math.floor(low)}px`)
  if (small !== Math.floor(low) < 30) tint()
  align()
}
function align() {
  const sheet = $('sheet').getBoundingClientRect(), box = prompt.getBoundingClientRect()
  const top = box.top - sheet.top
  letters.style.padding = `${top - prompt.scrollTop}px ${innerWidth - box.left - prompt.clientWidth}px 0 ${box.left}px`
  letters.style.clipPath = `inset(${Math.max(0, top - 6)}px 0 ${innerHeight - top - box.height}px 0)`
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

const shapeOptions = () => [...(photos.length ? [['photo', 'Same as photo']] : []), ...Object.entries(SHAPES).map(([id, [name]]) => [id, name])]
function drawControls() {
  const current = model()
  if (!current) return
  if (form.shape === 'photo' && !photos.length) form.shape = 'wide'
  if (!current.modes.some(mode => mode.id === form.mode)) form.mode = current.defaultMode
  choices('shape', shapeOptions(), form.shape, value => { form.shape = value; saveDraft(); drawControls() })
  $('quality').hidden = current.modes.length < 2
  choices('quality', current.modes.map(mode => [mode.id, mode.name]), form.mode, value => { form.mode = value; saveDraft(); drawControls() })
  choices('theme', [['system', 'Same as computer'], ['light', 'Light'], ['dark', 'Dark']], state.settings.theme, guard(theme => post('settings', { theme })))
  choices('count', [1, 2, 4].map(n => [n, String(n)]), form.count, value => { form.count = value; saveDraft(); drawControls() })
  $('model').textContent = current.name
  $('edit').hidden = !current.canEdit
  $('add-photo').hidden = !current.canEdit || photos.length >= current.maxPhotos
  $('computer').textContent = [state.computer.name, { cuda: 'NVIDIA CUDA', vulkan: 'Vulkan', metal: 'Apple Metal', cpu: 'processor only' }[state.computer.engine]].filter(Boolean).join(', ')
  $('tune').disabled = !!state.job
  $('tune').textContent = state.job?.kind === 'tune' ? `Testing, ${percent(state.job.part)}` : 'Find the fastest settings'
  drawGo()
}

function drawGo() {
  const { job, download } = state
  body.toggleAttribute('data-busy', !!job)
  const button = $('go')
  if (job) button.textContent = job.cancelling ? 'Stopping' : 'Stop'
  else button.textContent = model().installed ? (photos.length ? 'Change it' : 'Make it') : download ? 'See download' : 'Get this model'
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
    const left = job.expectedMs ? (job.expectedMs - elapsed) / 1000 : null
    stage = job.stage === 'sampling' ? `Step ${Math.min((job.step ?? 0) + 1, job.steps)} of ${job.steps}` : STAGES[job.stage] || 'Getting ready'
    if (job.count > 1) stage = `Picture ${job.index + 1} of ${job.count}. ${stage}`
    if (job.part !== null) { part = job.part; detail = `, ${percent(part)}` } else if (job.stage !== 'loading') {
      if (left > 1) detail = `, about ${spoken(left)} left`
      const steps = job.steps ? (job.stage === 'sampling' ? (job.step ?? 0) / job.steps * .88 : /decode|encoding/.test(job.stage) ? .9 : 0) : 0
      part = job.expectedMs ? Math.min(.97, elapsed / job.expectedMs) : steps
      // A new estimate may be longer; the bar waits for it instead of moving back.
      const key = `${job.id} ${job.index}`
      farthest = { key, part: farthest.key === key ? Math.max(farthest.part, part) : part }
      part = farthest.part
    }
  } else if (download) {
    part = download.done / download.total
    stage = download.phase === 'checking' ? 'Checking the download' : 'Downloading'
    detail = `, ${percent(part)}${download.rate > 1e5 && download.phase !== 'checking' ? `, about ${spoken((download.total - download.done) / download.rate)} left` : ''}`
  } else if (loading) {
    part = loading.part
    stage = 'Loading the model'
    detail = `, ${percent(part)}`
  } else if (!model().installed) stage = `${gigabytes(model().toDownload)} once${model().commercial ? '' : ', non-commercial use'}`
  if (offline) { stage = 'The app has stopped. Start it again with the launcher.'; detail = '' }
  if (stage + detail !== statusText) $('status').textContent = statusText = stage + detail
  if ($('spoken').textContent !== stage) $('spoken').textContent = stage
  document.title = job || download ? `${percent(part)} Portable Image Studio` : 'Portable Image Studio'
  $('progress').style.transform = `scaleX(${part})`
}
setInterval(tick, 200)

const licence = item => item.custom ? 'Check the license that came with this file.' : make('span', {}, make('b', { textContent: item.commercial ? 'Commercial use allowed. ' : 'Non-commercial use only. ' }), make('a', { href: item.licenseUrl, target: '_blank', rel: 'noreferrer', textContent: item.license }))
let modelsKey = ''
function drawModels() {
  const { download } = state
  const key = JSON.stringify([state.models, state.settings.modelId, download?.modelId, download?.phase, !!download])
  if (key !== modelsKey) {
    modelsKey = key
    const focus = document.activeElement?.dataset?.focus
    $('models').replaceChildren(...state.models.map(item => {
      const using = item.id === state.settings.modelId
      const action = make('div', { className: 'do' })
      const button = (label, run, style = 'line') => { const node = make('button', { type: 'button', className: style, textContent: label, onclick: guard(run) }); node.dataset.focus = `${item.id}`; action.append(node) }
      if (download?.modelId === item.id) {
        button('Pause download', () => post('download/cancel'))
        action.append(make('progress', { id: 'bar', max: 1 }), make('small', { id: 'amount' }))
      } else if (!item.installed) button(`Download ${gigabytes(item.toDownload)}`, async () => { await post('settings', { modelId: item.id }); await post('download', { modelId: item.id }) }, using ? 'go' : 'line')
      else if (using) action.append(make('b', { textContent: 'In use' }))
      else button('Use this', async () => { await post('settings', { modelId: item.id }); setPage('words') })
      return make('article', { className: 'model' }, make('h3', { textContent: item.name }), make('p', { textContent: item.summary }), make('p', { className: 'rule' }, licence(item)), action)
    }))
    if (focus) [...document.querySelectorAll('[data-focus]')].find(node => node.dataset.focus === focus)?.focus()
  }
  if (download && $('bar')) {
    $('bar').value = download.done / download.total
    $('amount').textContent = download.phase === 'checking' ? 'Checking what is already here' : `${gigabytes(download.done)} of ${gigabytes(download.total)}${download.rate > 1e5 ? `, about ${spoken((download.total - download.done) / download.rate)} left` : ''}`
  }
}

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

const small = image => `${image.thumb ? '/thumbs/' : '/images/'}${image.file}`
async function makeThumb(image) {
  const full = new Image()
  full.src = `/images/${image.file}`
  await full.decode()
  const width = 320, canvas = make('canvas', { width, height: Math.round(width * full.naturalHeight / full.naturalWidth) })
  const context = canvas.getContext('2d')
  context.imageSmoothingQuality = 'high'
  context.drawImage(full, 0, 0, canvas.width, canvas.height)
  await post('images/thumb', { file: image.file, data: canvas.toDataURL('image/webp', .8) })
  image.thumb = true
}

const SPRING = 'linear(0, .36 10%, .9 24%, 1.13 37%, 1.06 52%, .985 70%, 1)'
const dots = new WeakMap()
let centred = null, wandered = false
function drawRail() {
  const row = $('row')
  $('rail').hidden = !images.length
  $('every').hidden = images.length < 4
  $('every').textContent = `All ${images.length}`
  const nodes = images.map(image => {
    if (!dots.has(image)) dots.set(image, make('button', { type: 'button', title: image.prompt, ariaLabel: `Show: ${image.prompt}`, onclick: () => openImage(image) }, make('img', { loading: 'lazy', src: small(image), alt: '' })))
    const node = dots.get(image)
    // One Tab stop for the whole row. The arrow keys move along it.
    node.tabIndex = image === shown ? 0 : -1
    if (image === shown) node.setAttribute('aria-current', 'true'); else node.removeAttribute('aria-current')
    return node
  })
  // Nodes already in place stay there, so the circles can grow and shrink smoothly.
  const wanted = new Set(nodes)
  for (const node of [...row.children]) if (!wanted.has(node)) node.remove()
  const first = !row.children.length
  nodes.forEach((node, index) => {
    if (row.children[index] === node) return
    row.insertBefore(node, row.children[index] || null)
    if (calm.matches || (first && index > 14)) return
    // The first ones arrive one after another. A new picture pushes the others aside.
    if (first) node.animate([{ scale: 0, offset: 0 }], { duration: 600, delay: index * 45, easing: SPRING, fill: 'backwards' })
    else node.animate([{ scale: 0, width: '0px', marginRight: '-10px', offset: 0 }], { duration: 800, easing: SPRING })
  })
  if (centred !== shown) { wandered = false; centre() }
}
// Circles shrink as they slide in behind All, and All gives a small bounce for each one.
let shrunk = [], hiddenCount = 0
function swallow() {
  const row = $('row'), edge = row.scrollLeft, room = $('every').offsetWidth
  const near = []
  let count = 0
  if (room && !calm.matches) for (const node of row.children) {
    const middle = node.offsetLeft + node.offsetWidth / 2 - edge
    if (middle > room) break
    if (middle < room * .25) count++
    near.push([node, Math.min(1, Math.max(.4, .4 + .6 * middle / room))])
  }
  for (const node of shrunk) node.style.scale = ''
  for (const [node, scale] of near) node.style.scale = scale
  shrunk = near.map(([node]) => node)
  if (count !== hiddenCount && !calm.matches) $('every').animate([{ scale: 1 }, { scale: count > hiddenCount ? 1.12 : .92 }, { scale: 1 }], { duration: 260, easing: 'ease-out' })
  hiddenCount = count
}
function centre(smooth = centred !== null) {
  const row = $('row'), index = images.indexOf(shown)
  centred = shown
  if (index < 0) return
  // Worked out from the final sizes, because the circles are still changing size now.
  const style = getComputedStyle(row), size = parseFloat(style.getPropertyValue('--dot')), big = parseFloat(style.getPropertyValue('--big'))
  const middle = parseFloat(style.paddingLeft) + index * (size + parseFloat(style.columnGap)) + big / 2
  row.scrollTo({ left: middle - row.clientWidth / 2, behavior: smooth && !calm.matches ? 'smooth' : 'instant' })
}
function drawAll() {
  $('all').replaceChildren(...(images.length ? images.map(image => { const ratio = (image.width || 1) / (image.height || 1); const node = make('button', { type: 'button', ariaLabel: `Show: ${image.prompt}`, title: image.prompt, onclick: () => openImage(image, true, node) }, make('img', { src: small(image), loading: 'lazy', alt: '' })); node.style.flex = `${ratio} 1 ${ratio * 190}px`; node.style.aspectRatio = ratio; return node }) : [make('p', { textContent: 'Pictures you make appear here.' })]))
}
// `source` is what the picture flies out of. Without one it just appears.
async function openImage(image, lift = true, source = dots.get(image)) {
  if (lift && image === onStage && body.dataset.view === 'picture') return
  if (!lift || calm.matches || image === onStage) source = null
  shown = image
  $('caption').textContent = image.prompt || image.file
  $('save').href = `/images/${image.file}`
  $('save').download = image.file
  picture.alt = image.prompt || ''
  drawRail()
  source ||= lift && !calm.matches && image !== onStage && fresh !== image ? dots.get(image) : null
  const node = await showPicture(`/images/${image.file}`, false, source ? clearStage : land)
  if (!node) return
  onStage = image
  const from = source && (source === dots.get(image) ? inCircle(source) : inBox(source))
  if (lift && shown === image) { body.dataset.page = 'words'; setView('picture'); $('strip').focus({ preventScroll: true }) }
  if (from) takeOff(image, node, from)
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
  drawPhotos()
  await showPicture(photos.at(-1).url)
}
function drawPhotos() {
  $('photos').replaceChildren(...photos.map((photo, index) => {
    const node = make('button', { type: 'button', title: 'Remove this photo', ariaLabel: `Remove photo ${index + 1}`, onclick: () => { photos.splice(index, 1); drawPhotos(); prompt.focus() } })
    node.style.backgroundImage = `url("${photo.url}")`
    return node
  }))
  drawControls(); fit()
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
  sentPrompt = prompt.value
  await post('generate', { modelId: model().id, prompt: prompt.value, mode: form.mode, count: form.count, steps: form.steps, seed: form.seed, ...sizeFor(), photos: photos.map(photo => photo.url) })
})

// ── Events ──

$('form').addEventListener('submit', submit)
prompt.addEventListener('input', () => { fit(); saveDraft(); if (!$('notice').hidden) showNotice('') })
prompt.addEventListener('scroll', align)
$('model').onclick = () => setPage('models')
$('more').onclick = () => setPage('settings')
$('back').onclick = () => setPage('words')
$('every').onclick = () => setPage('all')
$('row').addEventListener('scroll', swallow, { passive: true })
// The row can be too short to reach the open picture until its circle has finished growing.
$('row').addEventListener('transitionend', event => { swallow(); if (event.propertyName === 'width' && event.target === dots.get(shown) && !wandered) centre() })
for (const kind of ['wheel', 'touchmove']) $('row').addEventListener(kind, () => { wandered = true }, { passive: true })
// A plain mouse wheel moves the row sideways.
$('row').addEventListener('wheel', event => { if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) { event.preventDefault(); $('row').scrollLeft += event.deltaY } }, { passive: false })
$('add-photo').onclick = () => $('photo-file').click()
$('photo-file').onchange = guard(async event => { const files = [...event.target.files]; event.target.value = ''; await addPhotos(files) })
$('refresh').onclick = guard(() => post('models/refresh'))
$('tune').onclick = guard(async () => { await post('tune', { modelId: model().id }) })
$('open-folder').onclick = guard(() => post('open-pictures'))
for (const id of ['steps', 'seed']) { $(id).value = form[id]; $(id).oninput = () => { $(id).value = $(id).value.replace(/\D/g, ''); form[id] = $(id).value; saveDraft() } }
$('again').onclick = $('pull').onclick = () => { if (shown?.prompt) { prompt.value = shown.prompt; saveDraft() } setView('write'); fit(); prompt.setSelectionRange(prompt.value.length, prompt.value.length) }
$('edit').onclick = guard(async () => { const image = shown; photos = []; prompt.value = ''; saveDraft(); await addPhotos([await (await fetch(`/images/${image.file}`)).blob()]) })
$('remove').onclick = guard(async () => {
  const image = shown, index = images.indexOf(image)
  await post('images/delete', { file: image.file })
  images.splice(index, 1)
  const next = images[Math.min(index, images.length - 1)]
  if (next) await openImage(next); else { shown = null; drawRail(); await showPicture(FIRST); setView('write') }
  showToast(9000, 'Picture deleted.', make('button', { type: 'button', className: 'text', textContent: 'Undo', onclick: guard(async () => { $('toast').hidden = true; await post('images/restore', { file: image.file }); images.splice(index, 0, image); await openImage(image) }) }))
})

addEventListener('keydown', event => {
  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && body.dataset.page === 'words' && body.dataset.view === 'write' && !state?.job) { event.preventDefault(); submit() }
  if (event.key === 'Escape') { if (body.dataset.page !== 'words') setPage('words'); else if (body.dataset.view === 'picture') setView('write'); else if (shown && !state?.job) { setView('picture'); $('strip').focus() } }
  if (body.dataset.view === 'picture' && /^Arrow(Left|Right)$/.test(event.key)) { const next = images[images.indexOf(shown) + (event.key === 'ArrowRight' ? 1 : -1)]; if (next) { event.preventDefault(); openImage(next) } }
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
  tint()
}
darkQuery.addEventListener('change', applyMode)
addEventListener('resize', () => { body.classList.add('still'); layout(); fit(); tint(); centre(false); requestAnimationFrame(() => body.classList.remove('still')) })

function connect() {
  const events = new EventSource('/api/events')
  events.addEventListener('state', event => {
    const before = state
    state = JSON.parse(event.data)
    clock = Date.now() - state.now
    applyMode(); drawControls(); drawModels()
    const { notice } = state
    if (notice && JSON.stringify(notice) !== JSON.stringify(before?.notice)) {
      if (notice.kind === 'tuned') showToast(7000, `Fastest settings saved: ${spoken(notice.ms / 1000)} a picture.`); else { if (body.dataset.page !== 'words') setPage('words'); showNotice(notice.message) }
    }
    // A stopped picture leaves its unfinished preview behind, so go back to the last real one.
    if (before?.job && !state.job && activePreview) { activePreview = null; showPicture(shown ? `/images/${shown.file}` : FIRST) }
  })
  events.addEventListener('preview', event => {
    const { id, image } = JSON.parse(event.data)
    activePreview = id
    if (body.dataset.view === 'write') showPicture(`data:image/png;base64,${image}`, true)
  })
  events.addEventListener('image', event => {
    const image = JSON.parse(event.data)
    activePreview = null
    images.unshift(image)
    // It is already in the big view as a preview, so it has nowhere to fly from.
    fresh = image
    openImage(image, prompt.value === sentPrompt && body.dataset.page === 'words')
    makeThumb(image).catch(() => {})
  })
  events.onopen = () => { offline = false; tick() }
  events.onerror = () => { offline = true; tick() }
}

applyMode()
await Promise.all([document.fonts.load('900 40px "Dela Gothic One"'), document.fonts.load('500 17px Figtree')])
images = await fetch('/api/images').then(response => response.json()).catch(() => [])
shown = images[0] || null
if (shown) { $('caption').textContent = shown.prompt }
await showPicture(shown ? `/images/${shown.file}` : FIRST)
if (shown) await openImage(shown, false)
drawRail()
connect()
fit()
for (const image of images.slice(0, 200)) if (!image.thumb) await makeThumb(image).catch(() => {})
