// The app's state: the queue, the current picture, and what the page is told about them.
import crypto from 'node:crypto'
import path from 'node:path'
import { DATA, readJson, writeJson } from './paths.mjs'
import * as machine from './machine.mjs'
import * as engine from './engine.mjs'
import * as gallery from './gallery.mjs'
import { allModels, findModel, publicModel } from './models.mjs'
import { cancelDownload, downloadState, startDownload } from './downloads.mjs'

const settingsFile = path.join(DATA, 'settings.json')
const settings = { theme: 'system', modelId: 'qwen-image-2.1', ...readJson(settingsFile, {}) }
const listeners = new Set()
const queue = []
let active = null
let notice = null
let models = []

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }

const describe = job => ({
  id: job.id, kind: job.kind, prompt: job.request?.prompt, width: job.request?.width, height: job.request?.height,
  modelId: job.model.id, stage: job.stage, step: job.step, steps: job.steps, index: job.index, count: job.count,
  startedAt: job.startedAt, expectedMs: job.expectedMs ?? null, cancelling: job.controller.signal.aborted,
})

export const refreshModels = () => { models = allModels().map(publicModel) }

export const snapshot = () => ({
  settings, models, notice, now: Date.now(),
  computer: { name: machine.gpuName, engine: engine.activeEngine || machine.preferredEngine || null },
  job: active && describe(active), queue: queue.map(describe), download: downloadState(),
})

const send = (type, data) => { for (const listener of listeners) listener(type, data) }
const changed = () => send('state', snapshot())
export function subscribe(listener) {
  listeners.add(listener)
  listener('state', snapshot())
  if (active?.preview) listener('preview', { id: active.id, image: active.preview })
  return () => listeners.delete(listener)
}

export function updateSettings(patch) {
  if (['system', 'light', 'dark'].includes(patch.theme)) settings.theme = patch.theme
  if (typeof patch.modelId === 'string' && findModel(patch.modelId)) settings.modelId = patch.modelId
  writeJson(settingsFile, settings)
  changed()
}

export const clearNotice = () => { notice = null; changed() }

function enqueue(job) {
  queue.push({ id: crypto.randomUUID(), controller: new AbortController(), stage: 'queued', step: null, steps: null, index: 0, ...job })
  notice = null
  changed()
  run()
}

const whole = (value, low, high, fallback) => value === undefined || value === null || value === '' ? fallback
  : Number.isInteger(Number(value)) && value >= low && value <= high ? Number(value) : fail(`Choose a whole number from ${low} to ${high}.`)

export function requestPictures(input) {
  const model = findModel(input.modelId) || fail('Choose a model first.')
  if (!models.find(item => item.id === model.id)?.installed) fail('Download this model first.', 409)
  const prompt = String(input.prompt || '').trim() || fail('Describe the picture first.')
  if (prompt.length > 8000) fail('The description is too long.')
  const size = name => Math.round(whole(input[name], 256, 2048, model.baseSize) / model.multiple) * model.multiple
  const photos = Array.isArray(input.photos) ? input.photos : []
  if (photos.length && !model.canEdit) fail(`${model.name} cannot start from a photo.`)
  if (photos.length > (model.maxPhotos || 0)) fail(`${model.name} can use up to ${model.maxPhotos} photos.`)
  if (!photos.every(photo => /^data:image\/(png|jpeg);base64,/.test(photo))) fail('Use PNG or JPEG photos.')
  const mode = model.modes.find(item => item.id === input.mode) || model.modes.find(item => item.id === model.defaultMode)
  if (queue.length >= 20) fail('The queue is full.', 429)
  enqueue({
    kind: 'picture', model, count: whole(input.count, 1, 8, 1),
    request: { prompt, photos, mode: mode.id, width: size('width'), height: size('height'), steps: whole(input.steps, 1, 60, mode.steps), seed: whole(input.seed, 0, 2147483647, null) },
  })
}

export function requestTuning(modelId) {
  const model = findModel(modelId) || fail('Choose a model first.')
  if (!models.find(item => item.id === model.id)?.installed) fail('Download this model first.', 409)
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
  try {
    job.stage = engine.isLoaded(job.model) ? 'preparing' : 'loading'
    job.startedAt = Date.now()
    changed()
    if (job.kind === 'tune') {
      const result = await engine.tune(job.model, signal, ({ index, count }) => { job.stage = 'tuning'; job.step = index; job.steps = count; changed() })
      notice = { kind: 'tuned', ms: result.best.ms }
    } else {
      await engine.ensureModel(job.model, signal)
      for (job.index = 0; job.index < job.count; job.index++) await makePicture(job, signal)
    }
  } catch (error) {
    if (!error.cancelled) {
      console.error(error.message)
      notice = { kind: 'error', code: error.code || 'engine', message: error.code && error.message.length < 300 ? error.message : engine.explain(error.message).message }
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
  const key = [engine.activeEngine, job.model.id, details.mode, details.steps, details.width, details.height, photos.length].join('|')
  Object.assign(job, { startedAt: Date.now(), expectedMs: machine.expectedMs(key), stage: 'preparing', step: null, steps: details.steps, preview: null })
  changed()
  const { png, ms } = await engine.generate(job.model, { ...details, seed, photos }, signal, progress => {
    if (progress.preview) { job.preview = progress.preview; send('preview', { id: job.id, image: progress.preview }) }
    if (progress.stage === job.stage && progress.step === job.step) return
    Object.assign(job, { stage: progress.stage, step: progress.step, steps: progress.steps ?? job.steps })
    changed()
  })
  machine.recordTiming(key, ms)
  const image = gallery.saveImage(png, { ...details, seed, photoCount: photos.length, modelId: job.model.id, modelName: job.model.name, ms })
  send('image', image)
}

export async function download(modelId) {
  const model = findModel(modelId) || fail('Unknown model.', 404)
  notice = null
  await new Promise((resolve, reject) => {
    startDownload(model, () => { resolve(); changed() }).then(resolve, error => {
      reject(error)
      if (!error.cancelled) notice = { kind: 'error', code: 'download', message: error.code === 'ENOSPC' ? 'The drive is full.' : `The download stopped. ${error.status ? error.message : 'Check the internet connection, then continue where it left off.'}` }
    }).finally(() => { refreshModels(); changed() })
  })
}
export { cancelDownload }
