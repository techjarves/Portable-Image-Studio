import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import { once } from 'node:events'
import { setTimeout as sleep } from 'node:timers/promises'
import { MODELS } from './paths.mjs'
import { missingFiles } from './models.mjs'

// Tests shorten this wait; the number of tries stays the same.
export const retry = { wait: 2000 }

let current = null
export const downloadState = () => current && { ...current.state }

// A file from a link carries a tag of that link, so half a file is never finished with the rest of another one.
const partOf = file => `${file.path}${file.tag ? `.${file.tag}` : ''}.part`

export function cancelDownload() { current?.controller.abort() }

export async function startDownload(model, changed) {
  if (current) throw Object.assign(new Error('Another download is already running.'), { status: 409 })
  const files = missingFiles(model)
  if (!files.length) return
  const partSize = file => { try { return fs.statSync(partOf(file)).size } catch { return 0 } }
  const total = files.reduce((sum, file) => sum + file.size, 0)
  const needed = total - files.reduce((sum, file) => sum + partSize(file), 0)
  const disk = fs.statfsSync(MODELS)
  const free = disk.bavail * disk.bsize
  if (free < needed + 5e8) {
    throw Object.assign(new Error(`This needs ${((needed + 5e8) / 1e9).toFixed(1)} GB of free space, and the drive has ${(free / 1e9).toFixed(1)} GB.`), { status: 507 })
  }

  const controller = new AbortController()
  const state = { modelId: model.id, name: model.name, done: 0, total, rate: 0, phase: 'downloading' }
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

// Model files come over HTTP/1.1. The built-in fetch picks HTTP/2, which stayed under 1 MB/s on a line that carried 6.
export async function request(url, options, hops = 5, seen = []) {
  const response = await new Promise((resolve, reject) => {
    (url.startsWith('https:') ? https : http).get(url, options, resolve).on('error', reject)
  })
  seen.push({ host: new URL(url).hostname, headers: response.headers })
  if (![301, 302, 303, 307, 308].includes(response.statusCode) || !response.headers.location) return response
  response.destroy()
  if (!hops) throw new Error('The download site sent too many redirects.')
  const next = new URL(response.headers.location, url).href
  if (url.startsWith('https:') && !next.startsWith('https:')) throw new Error('The download site sent an unsafe redirect.')
  return request(next, options, hops - 1, seen)
}

async function fetchFile(file, signal, progress, phase) {
  const part = partOf(file)
  fs.mkdirSync(path.dirname(file.path), { recursive: true })
  // A weak connection may drop many times in a large file, so only tries that bring nothing new are counted.
  // Starting a file over costs the person's data, so that happens once.
  for (let attempt = 1, startedOver = 0; ; attempt++) {
    let start = 0, have = 0
    try {
      have = fs.existsSync(part) ? fs.statSync(part).size : 0
      if (have > file.size) { fs.rmSync(part); have = 0 }
      const hash = crypto.createHash('sha256')
      if (have) {
        phase('checking')
        let checked = 0
        for await (const chunk of fs.createReadStream(part, { signal, highWaterMark: 4 << 20 })) { hash.update(chunk); checked += chunk.length; progress(checked) }
      }
      start = have
      phase('downloading')
      progress(have)
      if (have < file.size) {
        // Give up on a connection that goes quiet, then resume from what arrived.
        const stall = new AbortController()
        let timer = setTimeout(() => stall.abort(), 60000)
        const response = await request(file.url, { signal: AbortSignal.any([signal, stall.signal]), headers: have ? { Range: `bytes=${have}-` } : {} })
        if (![200, 206].includes(response.statusCode)) { response.destroy(); clearTimeout(timer); throw Object.assign(new Error('The download site has a problem'), { plain: `The download site answered with error ${response.statusCode}. Try again later.` }) }
        if (have && response.statusCode !== 206) { fs.rmSync(part); startedOver++; response.destroy(); clearTimeout(timer); continue }
        const out = fs.createWriteStream(part, { flags: 'a' })
        const failed = new Promise((_, reject) => out.once('error', reject))
        failed.catch(() => {})
        try {
          for await (const chunk of response) {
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
      if (file.sha256 && hash.digest('hex') !== file.sha256) { fs.rmSync(part); startedOver++; throw Object.assign(new Error(`${file.name} arrived damaged.`), { plain: 'A file arrived damaged and was removed. Try the download again.' }) }
      fs.renameSync(part, file.path)
      return
    } catch (error) {
      if (signal.aborted) throw Object.assign(new Error('Download stopped.'), { cancelled: true })
      if (!error.plain && have - start >= 1e6) attempt = 0
      if (error.code === 'ENOSPC' || attempt >= 5 || startedOver >= 2) throw error
      phase('waiting')
      await sleep(retry.wait * Math.max(1, attempt), undefined, { signal }).catch(() => {})
    }
  }
}
