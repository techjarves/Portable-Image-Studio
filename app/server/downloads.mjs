import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { MODELS } from './paths.mjs'
import { missingFiles } from './models.mjs'

// Tests shorten this wait; the number of tries stays the same.
export const retry = { wait: 2000 }

let current = null
export const downloadState = () => current && { ...current.state }

export function cancelDownload() { current?.controller.abort() }

export async function startDownload(model, changed) {
  if (current) throw Object.assign(new Error('Another download is already running.'), { status: 409 })
  const files = missingFiles(model)
  if (!files.length) return
  const partSize = file => { try { return fs.statSync(`${file.path}.part`).size } catch { return 0 } }
  const total = files.reduce((sum, file) => sum + file.size, 0)
  const needed = total - files.reduce((sum, file) => sum + partSize(file), 0)
  const disk = fs.statfsSync(MODELS)
  const free = disk.bavail * disk.bsize
  if (free < needed + 5e8) {
    throw Object.assign(new Error(`This needs ${(needed / 1e9).toFixed(1)} GB of free space, and the drive has ${(free / 1e9).toFixed(1)} GB.`), { status: 507 })
  }

  const controller = new AbortController()
  const state = { modelId: model.id, done: 0, total, rate: 0, phase: 'downloading' }
  current = { controller, state }
  changed()
  const samples = []
  const tick = setInterval(() => {
    samples.push([Date.now(), state.done])
    if (samples.length > 25) samples.shift()
    const [t0, d0] = samples[0]
    const [t1, d1] = samples.at(-1)
    state.rate = t1 > t0 ? Math.max(0, (d1 - d0) / (t1 - t0) * 1000) : 0
    changed()
  }, 400)

  try {
    let finished = 0
    for (const file of files) {
      await fetchFile(file, controller.signal, bytes => { state.done = finished + bytes }, phase => { state.phase = phase; samples.length = 0; state.rate = 0 })
      finished += file.size
    }
  } finally {
    clearInterval(tick)
    current = null
    changed()
  }
}

async function fetchFile(file, signal, progress, phase) {
  const part = `${file.path}.part`
  fs.mkdirSync(path.dirname(file.path), { recursive: true })
  for (let attempt = 1; ; attempt++) {
    try {
      let have = fs.existsSync(part) ? fs.statSync(part).size : 0
      if (have > file.size) { fs.rmSync(part); have = 0 }
      const hash = crypto.createHash('sha256')
      if (have) {
        phase('checking')
        let checked = 0
        for await (const chunk of fs.createReadStream(part, { signal, highWaterMark: 4 << 20 })) { hash.update(chunk); checked += chunk.length; progress(checked) }
      }
      phase('downloading')
      progress(have)
      if (have < file.size) {
        // Give up on a connection that goes quiet, then resume from what arrived.
        const stall = new AbortController()
        let timer = setTimeout(() => stall.abort(), 60000)
        const response = await fetch(file.url, { signal: AbortSignal.any([signal, stall.signal]), headers: have ? { Range: `bytes=${have}-` } : {} })
        if (!response.ok) throw new Error(`The download site answered with error ${response.status}.`)
        if (have && response.status !== 206) { fs.rmSync(part); await response.body.cancel(); clearTimeout(timer); continue }
        const out = fs.createWriteStream(part, { flags: 'a' })
        const failed = new Promise((_, reject) => out.once('error', reject))
        failed.catch(() => {})
        try {
          for await (const chunk of response.body) {
            clearTimeout(timer)
            timer = setTimeout(() => stall.abort(), 60000)
            hash.update(chunk)
            have += chunk.length
            if (!out.write(chunk)) await Promise.race([once(out, 'drain'), failed])
            progress(have)
          }
        } finally {
          clearTimeout(timer)
          await Promise.race([new Promise(resolve => out.end(resolve)), failed])
        }
      }
      if (have !== file.size) throw new Error('The connection closed early.')
      if (hash.digest('hex') !== file.sha256) { fs.rmSync(part); throw new Error(`${file.name} arrived damaged.`) }
      fs.renameSync(part, file.path)
      return
    } catch (error) {
      if (signal.aborted) throw Object.assign(new Error('Download stopped.'), { cancelled: true })
      if (error.code === 'ENOSPC' || attempt >= 5) throw error
      await new Promise(resolve => setTimeout(resolve, retry.wait * attempt))
    }
  }
}
