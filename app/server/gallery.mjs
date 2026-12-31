import fs from 'node:fs'
import path from 'node:path'
import { DATA, OUTPUTS, readJson, writeJson } from './paths.mjs'

const TRASH = path.join(OUTPUTS, 'deleted')
const THUMBS = path.join(DATA, 'thumbs')
const VALID = /^[0-9]{8}-[0-9]{6}-[0-9]+(-[0-9]+)?\.png$/

export const imagePath = name => VALID.test(name) ? path.join(OUTPUTS, name) : null
export const thumbPath = name => VALID.test(name) ? path.join(THUMBS, `${name}.webp`) : null
const sidecar = file => file.replace(/\.png$/, '.json')

export function listImages() {
  return fs.readdirSync(OUTPUTS).filter(name => VALID.test(name)).sort().reverse()
    .map(name => ({ prompt: '', ...readJson(sidecar(path.join(OUTPUTS, name)), {}), file: name, thumb: fs.existsSync(thumbPath(name)) }))
}

export function saveImage(buffer, details) {
  const now = new Date()
  const two = n => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  let name = `${stamp}-${details.seed}.png`
  for (let n = 2; fs.existsSync(path.join(OUTPUTS, name)); n++) name = `${stamp}-${details.seed}-${n}.png`
  const file = path.join(OUTPUTS, name)
  fs.writeFileSync(`${file}.tmp`, buffer)
  fs.renameSync(`${file}.tmp`, file)
  const saved = { ...details, created: now.toISOString() }
  writeJson(sidecar(file), saved)
  return { ...saved, file: name }
}

// The page draws small copies, because the server has no image tools of its own.
export function saveThumb(name, data) {
  const file = thumbPath(name)
  const match = /^data:image\/(?:webp|png);base64,([A-Za-z0-9+/=]+)$/.exec(data || '')
  if (!file || !match || match[1].length > 400000 || !fs.existsSync(path.join(OUTPUTS, name))) return
  fs.mkdirSync(THUMBS, { recursive: true })
  fs.writeFileSync(file, Buffer.from(match[1], 'base64'))
}

// Deleting moves the picture to outputs/deleted, so it can be undone.
function move(name, from, to) {
  if (!VALID.test(name)) throw Object.assign(new Error('Unknown picture.'), { status: 404 })
  fs.mkdirSync(to, { recursive: true })
  for (const item of [name, sidecar(name)]) {
    if (fs.existsSync(path.join(from, item))) fs.renameSync(path.join(from, item), path.join(to, item))
  }
}
export const deleteImage = name => move(name, OUTPUTS, TRASH)
export const restoreImage = name => move(name, TRASH, OUTPUTS)
