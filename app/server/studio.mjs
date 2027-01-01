// The app's state: the queue, the current picture, and what the page is told about them.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DATA, MODELS, OS, OUTPUTS, ROOT, driveProblem, readJson, writeJson } from './paths.mjs'
import * as machine from './machine.mjs'
import * as engine from './engine.mjs'
import * as gallery from './gallery.mjs'
import { chooseFile, chooseFolder } from './picker.mjs'
import { CUSTOM, allModels, copyingModel, findModel, linked, publicModel } from './models.mjs'
import { KINDS, inspectFile } from './modelfile.mjs'
import { checkLink } from './links.mjs'
import { LORAS, copyingLora, listLoras, loraFits } from './loras.mjs'
import { advise } from './fit.mjs'
import { readSpecs } from './specs.mjs'
import { version } from './update.mjs'
import { cancelDownload, downloadState, startDownload } from './downloads.mjs'

const settingsFile = path.join(DATA, 'settings.json')
const settings = { theme: 'system', ...readJson(settingsFile, {}) }
const listeners = new Set()
const queue = []
let active = null
let notice = null
let models = []
let loras = []
let update = null
let specs = null
let advice = { list: [], fits: new Map(), recommended: null }
// Set when the person unloads the model: it then stays out of memory until they load one or ask for a picture.
let resting = false

// The pictures folder is remembered for each system, because paths differ between them.
// A folder inside this app's own folder is stored without the start of its path, so it still works when the drive letter changes.
const inApp = dir => { const part = path.relative(ROOT, dir); return part && !part.startsWith('..') && !path.isAbsolute(part) ? part : null }
const pictures = () => settings.pictures?.[OS] || {}
const applyFolders = () => {
  const { folder, earlier = [] } = pictures()
  gallery.useFolders(folder ? path.resolve(ROOT, folder) : null, earlier.map(dir => path.resolve(ROOT, dir)))
}
applyFolders()

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }

// Linked model files are remembered for each system too.
const useLinked = () => { linked.files = (settings.linked?.[OS] || []).map(file => path.resolve(ROOT, file)) }
useLinked()
function saveLinked(files) {
  const before = settings.linked
  settings.linked = { ...before, [OS]: files.map(file => inApp(file) || file) }
  try { writeJson(settingsFile, settings) } catch (error) { settings.linked = before; throw error }
  useLinked()
}

// A finished file from the app itself is complete, so it does not have to wait like one being copied in.
const markDone = file => { const before = new Date(Date.now() - 60000); try { fs.utimesSync(file, before, before) } catch { /* it shows a moment later */ } }

const describe = job => ({
  id: job.id, kind: job.kind, prompt: job.request?.prompt, width: job.request?.width, height: job.request?.height,
  modelId: job.model.id, stage: job.stage, step: job.step, steps: job.steps, index: job.index, count: job.count,
  startedAt: job.startedAt, expectedMs: job.expectedMs ?? null, cancelling: job.controller.signal.aborted, part: job.part ?? null,
})

export async function refreshModels() {
  specs ||= await readSpecs(machine.preferredEngine, machine.gpuName)
  models = allModels().map(publicModel)
  advice = advise(allModels(), specs)
  loras = readLoras()
}
// Every LoRA with the models it fits: true, false, or null when only trying can tell.
const readLoras = () => listLoras().map(({ family, ...lora }) => ({ ...lora, made: KINDS[family] || (family === 'sd' ? 'Stable Diffusion' : null), fits: Object.fromEntries(allModels().map(model => [model.id, loraFits({ family }, model)])) }))
const ownModels = list => list.filter(model => model.custom)
// The Models screen asks this while it is open, so a file put in or taken out shows up by itself.
export async function lookForModels() {
  const key = list => JSON.stringify(ownModels(list).map(({ id, size }) => [id, size]))
  if (key(allModels().map(publicModel)) !== key(models) || JSON.stringify(readLoras()) !== JSON.stringify(loras)) { await refreshModels(); changed() }
  return { own: ownModels(models).map(({ id, name }) => ({ id, name })), loras: loras.map(({ file, name }) => ({ id: file, name })), copying: copyingModel() || copyingLora() }
}
engine.fitWith(model => advice.fits.get(model.id)?.args || [])

// Loading ahead of time is not a job the page has to wait for, unless a picture is already waiting behind it.
const current = () => {
  if (active && active.kind !== 'load') return describe(active)
  const next = queue[0]
  if (!next || next.kind === 'load') return null
  return { ...describe(next), stage: active ? 'loading' : 'preparing', part: active?.part ?? null }
}

const describeFolder = () => {
  const { folder } = pictures(), chosen = folder ? path.resolve(ROOT, folder) : null
  return { chosen, missing: !!chosen && gallery.saveFolder() !== chosen }
}

// The drive may move between computers. A model chosen on another one is not used where it does not fit, unless it is chosen here too.
const here = () => specs && [specs.kind, specs.memory, specs.card].join('|')
const chosenId = () => {
  const { list, fits, recommended } = advice
  const kept = list.some(model => model.id === settings.modelId) && (fits.get(settings.modelId)?.level !== 'no' || settings.chosenOn === here())
  return kept ? settings.modelId : recommended || list[0]?.id
}
const shown = () => advice.list.map(({ id }) => {
  const fit = advice.fits.get(id), best = id === advice.recommended
  return { ...models.find(model => model.id === id), fit: fit && { level: best ? 'best' : fit.level, note: best && !/slow without/i.test(fit.note) ? '' : fit.note } }
})

export const snapshot = () => ({
  version, update, settings: { ...settings, modelId: chosenId() }, models: shown(), loras, notice, pictures: describeFolder(), now: Date.now(),
  computer: { name: machine.gpuName, engine: engine.activeEngine || machine.preferredEngine || null },
  loaded: engine.loadedModel(), memory: engine.loadedMemory(), job: current(), queue: queue.map(describe),
  loading: active?.kind === 'load' ? { modelId: active.model.id, part: active.part ?? 0 } : null, download: downloadState(),
})

export const tellUpdate = found => { update = found; changed() }
const send = (type, data) => { for (const listener of listeners) listener(type, data) }
const changed = () => send('state', snapshot())

engine.whenStopped(changed)
export function subscribe(listener) {
  listeners.add(listener)
  preload()
  listener('state', snapshot())
  if (active?.preview) listener('preview', { id: active.id, image: active.preview })
  return () => listeners.delete(listener)
}

export function updateSettings(patch) {
  if (['system', 'light', 'dark'].includes(patch.theme)) settings.theme = patch.theme
  // The first-time tips show until they are finished or skipped.
  if (typeof patch.tipsSeen === 'boolean') settings.tipsSeen = patch.tipsSeen
  if (typeof patch.modelId === 'string' && findModel(patch.modelId)) { settings.modelId = patch.modelId; settings.chosenOn = here(); resting = false }
  // On a full drive the choice still counts until the app closes.
  try { writeJson(settingsFile, settings) } catch (error) { console.error(driveProblem(error) || error) }
  preload()
  changed()
}

// Only once, so the samples stay away after they are deleted.
export function addSamples() {
  if (settings.samplesAdded) return
  settings.samplesAdded = true
  try { gallery.addSamples(); writeJson(settingsFile, settings) } catch (error) { console.error(driveProblem(error) || error) }
}

// Without a folder, new pictures go back to `outputs`.
function setPicturesFolder(dir) {
  const old = pictures(), folder = !dir || path.resolve(dir) === OUTPUTS ? null : inApp(dir) || path.resolve(dir)
  if (folder && path.basename(folder) === 'deleted') fail('That folder is for deleted pictures. Choose another one.')
  if (folder) gallery.checkFolder(path.resolve(ROOT, folder))
  const earlier = [...new Set([...(old.earlier || []), old.folder])].filter(item => item && item !== folder)
  const before = settings.pictures
  settings.pictures = { ...before, [OS]: { folder, earlier } }
  try { writeJson(settingsFile, settings) } catch (error) { settings.pictures = before; throw error }
  applyFolders()
  changed()
}
export async function choosePicturesFolder() {
  const dir = await chooseFolder(gallery.saveFolder())
  if (dir) setPicturesFolder(dir)
}
export const resetPicturesFolder = () => setPicturesFolder(null)

// Uses a model where it is on this computer. A LoRA is small and has to be in the app's folder, so that one is copied.
export async function addFile() {
  const home = os.homedir(), downloads = path.join(home, 'Downloads')
  const file = await chooseFile(fs.existsSync(downloads) ? downloads : home)
  return file ? useFile(file) : {}
}
export async function useFile(file) {
  if (!/\.(safetensors|gguf)$/i.test(file)) fail('Choose a .safetensors or .gguf file.')
  const { type, problem } = inspectFile(file), name = path.basename(file).replace(/\.[^.]+$/, '')
  if (problem) fail(problem)
  if (type === 'lora') {
    const to = path.join(LORAS, path.basename(file))
    if (!/\.safetensors$/i.test(file)) fail('A LoRA has to be a .safetensors file.')
    if (path.resolve(file) === to || fs.existsSync(to)) fail(`You already have ${name}.`, 409)
    fs.mkdirSync(LORAS, { recursive: true })
    // Copied under another name first, so a full drive never leaves half a LoRA.
    const part = `${to}.part`
    try { await fs.promises.copyFile(file, part); fs.renameSync(part, to) } catch (error) { fs.rmSync(part, { force: true }); throw Object.assign(new Error(driveProblem(error) || 'The LoRA could not be copied.'), { status: 507 }) }
    markDone(to)
  } else {
    if (path.dirname(path.resolve(file)) === CUSTOM || linked.files.includes(path.resolve(file))) fail(`${name} is already in the list.`, 409)
    saveLinked([...linked.files, path.resolve(file)])
  }
  await refreshModels()
  changed()
  return { name, type }
}
// Takes a linked model out of the list. Its file stays where it is.
export async function removeFile(id) {
  const model = findModel(id)
  if (!model?.from) fail('Only a model used from your computer can be removed here.')
  if ([active, ...queue].some(job => job?.model.id === id && job.kind !== 'load')) fail('Wait for the picture to finish, or stop it first.', 409)
  if (active?.model.id === id) active.controller.abort()
  else if (engine.loadedModel() === id) await engine.stopEngine()
  saveLinked(linked.files.filter(file => file !== model.checkpoint))
  await refreshModels()
  preload()
  changed()
}

let checked = null
export async function lookAtLink(url) {
  checked = null
  const { sha256, folder, ...about } = await checkLink(url)
  checked = { ...about, sha256, folder }
  return about
}
export async function addLink(url) {
  const found = checked?.url === url ? checked : await checkLink(url)
  const model = { id: `link:${found.file}`, name: found.name, files: [{ name: found.file, folder: found.folder, url: found.url, size: found.size, sha256: found.sha256, tag: crypto.createHash('sha256').update(`${found.url} ${found.size}`).digest('hex').slice(0, 8) }] }
  await fetchModel(model, 'link', () => markDone(path.join(MODELS, found.folder, found.file)))
}

export const clearNotice = () => { notice = null; changed() }

function enqueue(job) {
  resting = false
  queue.push({ id: crypto.randomUUID(), controller: new AbortController(), stage: 'queued', step: null, steps: null, index: 0, startedAt: Date.now(), ...job })
  if (job.kind !== 'load') notice = null
  changed()
  run()
}

// Puts the chosen model in memory while the person is still writing, so the first picture starts at once.
export function preload() {
  const model = findModel(chosenId())
  if (resting || !listeners.size || !model || !models.find(item => item.id === model.id)?.installed) return
  if (queue.some(job => job.kind !== 'load') || (active && active.kind !== 'load')) return
  queue.length = 0
  if (active) {
    if (active.model.id === model.id && !active.controller.signal.aborted) return
    active.controller.abort()
  } else if (engine.isLoaded(model)) return
  enqueue({ kind: 'load', model, count: 1 })
}
export async function unload() {
  if (queue.some(job => job.kind !== 'load') || (active && active.kind !== 'load')) fail('Wait for the picture to finish, or stop it first.', 409)
  resting = true
  queue.length = 0
  active?.controller.abort()
  await engine.stopEngine()
  changed()
}
const dropOtherLoad = model => { if (active?.kind === 'load' && active.model.id !== model.id) active.controller.abort() }

const whole = (value, low, high, fallback) => value === undefined || value === null || value === '' ? fallback
  : Number.isInteger(Number(value)) && value >= low && value <= high ? Number(value) : fail(`Choose a whole number from ${low} to ${high}.`)

export function requestPictures(input) {
  const model = findModel(input.modelId) || fail('Choose a model first.')
  if (!models.find(item => item.id === model.id)?.installed) fail(model.problem || 'Download this model first.', 409)
  const prompt = String(input.prompt || '').trim() || fail('Describe the picture first.')
  if (prompt.length > 8000) fail('The description is too long.')
  const size = name => Math.round(whole(input[name], 256, 2048, model.baseSize) / model.multiple) * model.multiple
  const photos = Array.isArray(input.photos) ? input.photos : []
  if (photos.length && !model.canEdit) fail(`${model.name} cannot start from a photo.`)
  if (photos.length > (model.maxPhotos || 0)) fail(`${model.name} can use up to ${model.maxPhotos} photos.`)
  if (!photos.every(photo => /^data:image\/(png|jpeg);base64,/.test(photo))) fail('Use PNG or JPEG photos.')
  const mode = model.modes.find(item => item.id === input.mode) || model.modes.find(item => item.id === model.defaultMode)
  let lora = null
  if (input.lora) {
    const found = listLoras().find(item => item.file === input.lora.file) || fail('That LoRA is no longer in the models/loras folder.')
    if (loraFits(found, model) === false) fail(`${found.name} was not made for ${model.name}. Choose another LoRA or model.`)
    const strength = Number(input.lora.strength ?? 1)
    if (!(strength >= 0.1 && strength <= 2)) fail('Choose a LoRA strength from 0.1 to 2.')
    lora = { file: found.file, name: found.name, strength }
  }
  if (queue.length >= 20) fail('The queue is full.', 429)
  dropOtherLoad(model)
  enqueue({
    kind: 'picture', model, count: whole(input.count, 1, 8, 1),
    request: { prompt, photos, mode: mode.id, width: size('width'), height: size('height'), steps: whole(input.steps, 1, 60, mode.steps), seed: whole(input.seed, 0, 2147483647, null), ...(lora && { lora }) },
  })
}

export function requestTuning(modelId) {
  const model = findModel(modelId) || fail('Choose a model first.')
  if (!models.find(item => item.id === model.id)?.installed) fail('Download this model first.', 409)
  dropOtherLoad(model)
  enqueue({ kind: 'tune', model, count: 1 })
}

export function cancel(id) {
  const position = queue.findIndex(job => job.id === id)
  if (position >= 0) queue.splice(position, 1)
  else if (active?.id === id) active.controller.abort()
  changed()
}

async function run() {
  if (active || !queue.length) return
  const job = active = queue.shift()
  const { signal } = job.controller
  const loading = part => { if (Math.floor(part * 100) !== Math.floor((job.part ?? 0) * 100)) { job.part = part; changed() } }
  try {
    job.stage = engine.isLoaded(job.model) ? 'preparing' : 'loading'
    job.startedAt = Date.now()
    changed()
    if (job.kind === 'tune') {
      const result = await engine.tune(job.model, signal, ({ index = 0, count = null, part }) => {
        const same = job.stage === 'tuning' && job.step === index && job.steps === count
        Object.assign(job, { stage: 'tuning', step: index, steps: count })
        if (part !== undefined) loading(part)
        if (!same) changed()
      })
      notice = { kind: 'tuned', ms: result.best.ms }
    } else if (job.kind === 'load') await engine.ensureModel(job.model, signal, loading)
    else {
      await engine.ensureModel(job.model, signal, loading)
      for (job.index = 0; job.index < job.count; job.index++) await makePicture(job, signal)
    }
  } catch (error) {
    if (!error.cancelled) {
      console.error(error.message)
      // A model that fails to load ahead of time is reported when a picture is asked for.
      if (job.kind !== 'load') notice = { kind: 'error', code: error.code || 'engine', message: driveProblem(error) || (/^[a-z]+$/.test(error.code) && error.message.length < 300 ? error.message : engine.explain(error.message).message) }
    }
  } finally {
    active = null
    changed()
    run()
  }
}

async function makePicture(job, signal) {
  if (signal.aborted) return
  const { photos, ...details } = job.request
  const seed = details.seed === null ? crypto.randomInt(2147483647) : (details.seed + job.index) % 2147483648
  const key = [engine.activeEngine, job.model.id, details.mode, details.steps, details.width, details.height, photos.length, ...(details.lora ? ['lora'] : [])].join('|')
  Object.assign(job, { startedAt: Date.now(), expectedMs: machine.expectedMs(key), stage: 'preparing', step: null, steps: details.steps, preview: null, part: null })
  const prior = job.expectedMs
  let firstStep = 0
  changed()
  const { png, ms } = await engine.generate(job.model, { ...details, seed, photos }, signal, progress => {
    if (progress.preview) { job.preview = progress.preview; send('preview', { id: job.id, image: progress.preview }) }
    if (progress.stage === job.stage && progress.step === job.step) return
    Object.assign(job, { stage: progress.stage, step: progress.step, steps: progress.steps ?? job.steps })
    // From the second step on, the time left comes from this picture's own speed, plus a tenth for finishing it.
    // The first step also reads the words and photos, so on its own it only guides a picture never timed before.
    if (progress.stage === 'sampling' && job.step > 0) {
      const elapsed = Date.now() - job.startedAt
      firstStep ||= elapsed / job.step
      const perStep = job.step > 1 ? (elapsed - firstStep) / (job.step - 1) : firstStep
      if (job.step > 1 || !prior) job.expectedMs = Math.round(elapsed + perStep * (job.steps - job.step) + perStep * job.steps * .1)
    }
    changed()
  })
  machine.recordTiming(key, ms)
  if (details.lora && engine.loraWasSkipped()) notice = { kind: 'hint', message: `Your picture is ready, but ${details.lora.name} does not fully fit ${job.model.name}, so it may have changed little or nothing.` }
  keepPicture(png, { ...details, seed, photoCount: photos.length, modelId: job.model.id, modelName: job.model.name, ms })
}

// A finished picture that cannot be saved waits in memory and is saved as soon as the drive has room again.
const unsaved = []
export const waiting = { ms: 3000 }
function savePicture({ png, details }) { send('image', gallery.saveImage(png, details)) }
function keepPicture(png, details) {
  try { savePicture({ png, details }) } catch (error) {
    if (!driveProblem(error)) throw error
    unsaved.push({ png, details })
    const problem = error.code === 'ENOSPC' ? 'The drive is full' : 'The app cannot write to its drive'
    notice = { kind: 'error', code: 'unsaved', message: `${problem}, so your picture is not saved yet. Keep the app open: it is saved as soon as there is room.` }
    changed()
    if (unsaved.length === 1) setTimeout(saveWaiting, waiting.ms)
  }
}
function saveWaiting() {
  try {
    while (unsaved.length) { savePicture(unsaved[0]); unsaved.shift() }
    if (notice?.code === 'unsaved') notice = null
    changed()
  } catch { setTimeout(saveWaiting, waiting.ms) }
}

export const download = modelId => fetchModel(findModel(modelId) || fail('Unknown model.', 404), 'download')
async function fetchModel(model, code, done = () => {}) {
  notice = null
  await new Promise((resolve, reject) => {
    startDownload(model, () => { resolve(); changed() }).then(() => { done(); resolve() }, error => {
      reject(error)
      if (!error.cancelled) notice = { kind: 'error', code, message: driveProblem(error) || `The download stopped. ${error.status ? error.message : error.plain || 'Check the internet connection, then continue where it left off.'}` }
    }).finally(async () => { await refreshModels(); preload(); changed() })
  })
}
export { cancelDownload }
