// Facts and timings that belong to one computer, not to the portable folder.
import crypto from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { DATA, OS, RUNTIME, readJson, writeJson } from './paths.mjs'

const setup = readJson(path.join(RUNTIME, 'setup.json'), {})
export const engines = setup.engines || []
export const preferredEngine = setup.preferred || engines[0]
export const engineVersion = setup.engine || ''

let file
let record = { timings: {}, tuned: {} }
export let gpuName = ''

export function identify(device) {
  gpuName = device || os.cpus()[0]?.model || 'Unknown'
  const id = crypto.createHash('sha256').update([OS, gpuName, os.totalmem(), engineVersion].join('|')).digest('hex').slice(0, 12)
  file = path.join(DATA, 'computers', `${id}.json`)
  record = { timings: {}, tuned: {}, ...readJson(file, {}) }
}

const save = () => { if (file) try { writeJson(file, record) } catch { /* the drive may be read-only or gone */ } }

export const tuned = key => record.tuned[key]
export function setTuned(key, value) { record.tuned[key] = value; save() }

export const expectedMs = key => record.timings[key] ?? null
export function recordTiming(key, ms) {
  const old = record.timings[key]
  record.timings[key] = Math.round(old ? old * 0.5 + ms * 0.5 : ms)
  save()
}
