// Runs the image engine as a private child process and talks to its job API.
import { spawn, execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { OS, RUNTIME } from './paths.mjs'
import * as machine from './machine.mjs'
import { engineArgs, isInstalled } from './models.mjs'
import { readSpecs } from './specs.mjs'

const exe = OS === 'windows' ? 'sd-server.exe' : 'sd-server'
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let child = null
let base = ''
let key = ''
let loadedId = null
let extraArgs = null
let memory = null
let tail = []
export let activeEngine = null
let stopped = () => {}
export const whenStopped = listener => { stopped = listener }

function environment(dir) {
  const env = { ...process.env }
  const name = { linux: 'LD_LIBRARY_PATH', mac: 'DYLD_LIBRARY_PATH' }[OS]
  if (name) env[name] = [dir, env[name]].filter(Boolean).join(path.delimiter)
  return env
}

export function detectDevice() {
  const id = machine.preferredEngine
  if (!id) return ''
  const dir = path.join(RUNTIME, 'engine', id)
  try {
    const text = execFileSync(path.join(dir, exe), ['--list-devices'], { cwd: dir, env: environment(dir), encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'ignore'] })
    const devices = text.split(/\r?\n/).filter(line => line.includes('\t')).map(line => line.split('\t'))
    return (devices.find(([name]) => !/^cpu/i.test(name)) || devices[0])?.[1]?.trim() || ''
  } catch { return '' }
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})

const lastLines = () => tail.join('\n')

export function explain(text) {
  if (/out of memory|failed to allocate|alloc.*fail|OutOfDeviceMemory|insufficient memory|ErrorOutOf/i.test(text)) {
    return { code: 'memory', message: 'This picture needed more memory than the computer has free. Close other apps that use the graphics card, or choose a smaller model or picture.' }
  }
  return { code: 'engine', message: 'The image engine stopped unexpectedly. Try again; if it keeps happening, the details are in engine.log.' }
}

// Reads how much of the model is in memory from the engine's own output. Parts load one after another.
export function loadMeter(report) {
  const sizes = []
  let finished = 0, last = 0
  return text => {
    for (const line of text.split(/[\r\n]+/)) {
      const weights = /(?:model|VAE) weights: ([\d.]+) MiB/.exec(line)
      if (weights) { sizes.push(Number(weights[1])); continue }
      const count = /\| *(\d+)\/(\d+) - +[\d.]+[KMG]B\/s/.exec(line)
      if (/loading tensors completed/.test(line)) finished++
      else if (!count) continue
      const total = sizes.reduce((a, b) => a + b, 0)
      if (!total) continue
      const before = sizes.slice(0, finished).reduce((a, b) => a + b, 0)
      const part = Math.min(1, (before + (count ? (sizes[finished] || 0) * count[1] / count[2] : 0)) / total)
      if (part > last) report(last = part)
    }
  }
}

// The memory the loaded model takes, in bytes: the engine prints the size of each part.
export const modelMemory = text => [...text.matchAll(/(?:model|VAE) weights: ([\d.]+) MiB/g)].reduce((sum, [, size]) => sum + Number(size), 0) * 1048576

async function launch(id, model, args, signal, onLoad = () => {}) {
  const dir = path.join(RUNTIME, 'engine', id)
  const port = await freePort()
  key = crypto.randomBytes(24).toString('hex')
  const keyFile = path.join(RUNTIME, 'engine.key')
  fs.writeFileSync(keyFile, key, { mode: 0o600 })
  tail = []
  // Asked now, so the answer is ready long before the model is.
  let told = ''
  const specs = readSpecs(id, machine.gpuName)
  const log = fs.createWriteStream(path.join(RUNTIME, 'engine.log'))
  log.on('error', () => {})
  const proc = spawn(path.join(dir, exe), ['--listen-ip', '127.0.0.1', '--listen-port', String(port), '--api-key-file', keyFile, '--eager-load', ...engineArgs(model), ...args],
    { cwd: dir, env: environment(dir), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  child = proc
  loadedId = null
  const meter = loadMeter(onLoad)
  const keep = data => {
    log.write(data)
    if (/skip incompatible LoRA|unused LoRA/i.test(data)) skippedLora = true
    if (loadedId === null) { meter(String(data)); told += data }
    tail = [...tail, ...String(data).split(/[\r\n]+/)].filter(Boolean).slice(-80)
  }
  proc.stdout.on('data', keep)
  proc.stderr.on('data', keep)
  let ended = false
  proc.once('error', error => { ended = true; keep(String(error)) })
  proc.once('exit', () => { ended = true; log.end(); if (child === proc) { child = null; loadedId = null; activeEngine = null; stopped() } })
  base = `http://127.0.0.1:${port}`
  try {
    for (;;) {
      if (signal?.aborted) throw Object.assign(new Error('Cancelled'), { cancelled: true })
      if (ended) throw Object.assign(new Error(lastLines()), explain(lastLines()))
      try { if ((await call('/sdcpp/v1/capabilities')).ok) break } catch { /* still loading */ }
      await sleep(150)
    }
  } catch (error) { await stopEngine(); throw error } finally { fs.rmSync(keyFile, { force: true }) }
  const used = modelMemory(told), { kind, card, memory: shared } = await specs, total = kind === 'card' ? card : shared
  // It may have been stopped while the total was being looked up.
  if (child !== proc) throw Object.assign(new Error('Cancelled'), { cancelled: true })
  // A model larger than the card is split between it and normal memory. In low-memory mode the parts come and go.
  memory = used && !args.includes('disk') ? { used, total: total >= used ? total : null, card: kind === 'card', split: kind === 'card' && total > 0 && used > total } : null
  loadedId = model.id
  extraArgs = args.join(' ')
  activeEngine = id
}

const call = (route, options = {}) => fetch(base + route, {
  ...options, headers: { 'X-Api-Key': key, 'Content-Type': 'application/json', ...options.headers }, signal: AbortSignal.timeout(20000),
})

export async function stopEngine() {
  const proc = child
  if (!proc) return
  // From here on a new picture has to load the model again, even while the old process is still closing.
  loadedId = null
  const gone = new Promise(resolve => proc.once('exit', resolve))
  proc.kill()
  await Promise.race([gone, sleep(4000)])
  if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
}
export function killEngineNow() { child?.kill('SIGKILL') }

export const isLoaded = model => !!child && loadedId === model.id
export const loadedModel = () => child ? loadedId : null
export const loadedMemory = () => loadedModel() ? memory : null

const tuneKey = (id, model) => `${id}|${model.id}`
// What a model needs to fit this computer, on top of the fastest settings.
let fitting = () => []
export const fitWith = choose => { fitting = choose }
const argsFor = (id, model) => [...(machine.tuned(tuneKey(id, model))?.args || CANDIDATES[id]?.[0] || []), ...fitting(model)]

export async function ensureModel(model, signal, onLoad) {
  if (isLoaded(model) && extraArgs === argsFor(activeEngine, model).join(' ')) return
  if (!isInstalled(model)) throw Object.assign(new Error('Download this model first.'), { code: 'missing', status: 409 })
  const order = [machine.preferredEngine, ...machine.engines.filter(id => id !== machine.preferredEngine)].filter(Boolean)
  if (!order.length) throw Object.assign(new Error('Setup has not finished. Close this window and start the app again.'), { code: 'setup' })
  await stopEngine()
  let failure
  for (const id of order) {
    try { return await launch(id, model, argsFor(id, model), signal, onLoad) } catch (error) {
      if (error.cancelled || error.code === 'memory') throw error
      failure = error
    }
  }
  throw failure
}

// The engine leaves out the parts of a LoRA that do not fit the model, and only its output says so.
let skippedLora = false
export const loraWasSkipped = () => skippedLora

// The engine's own spelling of each LoRA's place, which may use the other kind of slash on Windows.
async function loraPaths(wanted) {
  if (!wanted.length) return []
  const list = (await (await call('/sdcpp/v1/capabilities')).json().catch(() => ({}))).loras || []
  return wanted.map(({ place, strength }) => ({ path: list.find(item => item.path.replaceAll('\\', '/') === place)?.path || place, multiplier: strength }))
}

// One picture. onProgress receives { stage, step, steps, elapsed, preview }.
export async function generate(model, request, signal, onProgress = () => {}) {
  const mode = model.modes.find(item => item.id === request.mode) || model.modes[0]
  const body = {
    prompt: request.prompt, negative_prompt: request.negative || '', width: request.width, height: request.height,
    seed: request.seed, batch_count: 1, embed_image_metadata: false, ref_images: request.photos || [],
    sample_params: {
      sample_steps: request.steps || mode.steps, guidance: { txt_cfg: request.cfg ?? mode.cfg },
      ...(model.sampler && { sample_method: model.sampler }), ...(model.scheduler && { scheduler: model.scheduler }),
    },
    lora: await loraPaths([...(mode.lora ? [{ place: `${model.id}/${mode.lora}`, strength: 1 }] : []), ...(request.lora ? [{ place: `loras/${request.lora.file}`, strength: request.lora.strength }] : [])]),
    preview: request.preview === false ? 'none' : 'proj', preview_interval: 1, output_format: 'png', output_compression: 90,
  }
  skippedLora = false
  const submitted = await call('/sdcpp/v1/img_gen', { method: 'POST', body: JSON.stringify(body) })
  const accepted = await submitted.json().catch(() => ({}))
  if (!submitted.ok) throw Object.assign(new Error(accepted.message || accepted.error?.message || accepted.error || 'The engine refused these settings.'), { code: 'settings' })

  let shown = ''
  let asked = false
  for (;;) {
    if (signal?.aborted && !asked) { asked = true; await call(`/sdcpp/v1/jobs/${accepted.id}/cancel`, { method: 'POST' }).catch(() => {}) }
    let job
    try { job = await (await call(`/sdcpp/v1/jobs/${accepted.id}`)).json() } catch (error) {
      if (!child) { if (asked) throw Object.assign(new Error('Cancelled'), { cancelled: true }); throw Object.assign(new Error(lastLines()), explain(lastLines())) }
      await sleep(300)
      continue
    }
    if (job.status === 'completed') {
      return { png: Buffer.from(job.result.images[0].b64_json, 'base64'), ms: job.completed - job.started }
    }
    if (job.status === 'cancelled') throw Object.assign(new Error('Cancelled'), { cancelled: true })
    if (job.status === 'failed') throw Object.assign(new Error(job.error?.message), explain(`${job.error?.message}\n${lastLines()}`))
    const progress = job.progress || {}
    const mark = job.preview ? `${job.preview.pass}/${job.preview.step}` : ''
    // The engine still says "preparing" while it draws the first step, and only counts a step once it is done.
    const drawing = progress.stage === 'sampling' || progress.stage === 'preparing'
    onProgress({
      stage: drawing ? 'sampling' : progress.stage || 'preparing', step: drawing ? progress.completed ?? 0 : null, steps: progress.stage === 'sampling' ? progress.total : null, elapsed: progress.elapsed_ms || 0,
      preview: mark && mark !== shown ? job.preview.b64_json : undefined,
    })
    shown = mark
    await sleep(120)
  }
}

// Settings worth comparing on each kind of engine. The first entry is used until a test finds a faster one.
const CANDIDATES = {
  cuda: [[], ['--attn-type', 'flash'], ['--attn-type', 'auto,diffusion=sage'], ['--conv-direct', 'on']],
  vulkan: [[], ['--attn-type', 'off'], ['--conv-direct', 'on']],
  metal: [['--conv-direct', 'on']],
  cpu: [[]],
}

export async function tune(model, signal, report) {
  await ensureModel(model, signal, part => report({ part: part * .1 }))
  const id = activeEngine
  const options = CANDIDATES[id] || [[]]
  const request = { prompt: 'a red bicycle against a white wall', width: model.baseSize, height: model.baseSize, seed: 7, mode: model.defaultMode, preview: false }
  const results = []
  for (const [index, args] of options.entries()) {
    // Loading, a small warm-up and one full picture, as a share of the whole test.
    const at = share => report({ index, count: options.length, part: .1 + .9 * (index + share) / options.length })
    at(0)
    try {
      await stopEngine()
      await launch(id, model, [...args, ...fitting(model)], signal, part => at(part * .25))
      await generate(model, { ...request, width: 256, height: 256, steps: 1 }, signal)
      results.push({ args, ms: (await generate(model, request, signal, ({ step, steps }) => { if (step && steps) at(.3 + .65 * step / steps) })).ms })
    } catch (error) {
      if (error.cancelled) throw error
      results.push({ args, error: error.message.slice(-300) })
    }
  }
  const timed = results.filter(item => item.ms)
  if (!timed.length) throw Object.assign(new Error('None of the settings worked.'), { code: 'engine' })
  const fastest = timed.reduce((a, b) => b.ms < a.ms ? b : a)
  // Ignore differences small enough to be noise.
  const plain = timed.find(item => item.args === options[0])
  const best = plain && plain.ms <= fastest.ms * 1.03 ? plain : fastest
  machine.setTuned(tuneKey(id, model), { args: best.args, ms: best.ms, results, date: new Date().toISOString() })
  await ensureModel(model, signal)
  return { engine: id, best, results }
}
