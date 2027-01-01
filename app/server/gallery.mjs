import fs from 'node:fs'
import path from 'node:path'
import { DATA, OUTPUTS, SAMPLES, readJson, writeJson, writeWhole } from './paths.mjs'

const THUMBS = path.join(DATA, 'thumbs')
const VALID = /^[0-9]{8}-[0-9]{6}-[0-9]+(-[0-9]+)?\.png$/

// New pictures go to the chosen folder. Pictures in `outputs` and in folders chosen earlier stay where they are and are still shown.
let chosen = null
let earlier = []
export function useFolders(folder, past = []) { chosen = folder; earlier = past }
const usable = dir => { try { return fs.statSync(dir).isDirectory() } catch { return false } }
// A chosen folder can be on a drive that is not plugged in. Until it is back, pictures are saved in `outputs`.
export const saveFolder = () => chosen && usable(chosen) ? chosen : OUTPUTS
const folders = () => [...new Set([chosen, OUTPUTS, ...earlier])].filter(dir => dir && usable(dir))
const deletedIn = dir => path.join(dir, 'deleted')
const folderOf = (name, inside = dir => dir) => folders().find(dir => fs.existsSync(path.join(inside(dir), name)))
export function checkFolder(dir) {
  const probe = path.join(dir, `.portable-image-studio-${process.pid}`)
  try { fs.writeFileSync(probe, ''); fs.rmSync(probe) } catch { throw Object.assign(new Error('Pictures cannot be saved in that folder. Choose another one.'), { status: 400 }) }
}

export const imagePath = name => VALID.test(name) ? path.join(folderOf(name) || OUTPUTS, name) : null
export function savedFiles(names) {
  const files = [...new Set(Array.isArray(names) ? names : [])].map(name => imagePath(String(name)))
  if (!files.length || !files.every(file => file && fs.existsSync(file))) throw Object.assign(new Error('One of those pictures is no longer in its folder.'), { status: 404 })
  return files
}
export const thumbPath = name => VALID.test(name) ? path.join(THUMBS, `${name}.webp`) : null
const sidecar = file => file.replace(/\.png$/, '.json')

// Names use the clock of the computer that made the picture, and two computers can be set to different time zones.
// The saved time is the same everywhere. The name only counts when there is none.
const madeAt = image => Date.parse(image.created) || Date.parse(image.file.replace(/^(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d).*$/, '$1-$2-$3T$4:$5:$6')) || 0

export function listImages() {
  const found = new Map()
  for (const dir of folders()) {
    let names = []
    try { names = fs.readdirSync(dir) } catch { /* the drive went away */ }
    for (const name of names) if (VALID.test(name) && !found.has(name)) found.set(name, dir)
  }
  return [...found.keys()].sort().reverse()
    .map(name => ({ prompt: '', ...readJson(sidecar(path.join(found.get(name), name)), {}), file: name, thumb: fs.existsSync(thumbPath(name)) }))
    .sort((a, b) => madeAt(b) - madeAt(a))
}

export function saveImage(buffer, details) {
  const now = new Date()
  const two = n => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${two(now.getMonth() + 1)}${two(now.getDate())}-${two(now.getHours())}${two(now.getMinutes())}${two(now.getSeconds())}`
  let name = `${stamp}-${details.seed}.png`
  for (let n = 2; folderOf(name) || folderOf(name, deletedIn); n++) name = `${stamp}-${details.seed}-${n}.png`
  const saved = { ...details, created: now.toISOString() }
  const write = dir => {
    const file = path.join(dir, name)
    writeWhole(file, buffer)
    try { writeJson(sidecar(file), saved) } catch (error) { fs.rmSync(file, { force: true }); throw error }
  }
  // A full or unplugged drive must not cost a finished picture.
  const dir = saveFolder()
  try { write(dir) } catch (error) { if (dir === OUTPUTS) throw error; write(OUTPUTS) }
  return { ...saved, file: name }
}

// A new copy of the app starts with a few pictures. They are copied, so they can be edited and deleted like any other.
export function addSamples() {
  if (listImages().length || folders().some(dir => usable(deletedIn(dir)))) return
  let names = []
  try { names = fs.readdirSync(SAMPLES).filter(name => VALID.test(name)) } catch { return }
  for (const name of names) for (const file of [sidecar(name), name]) writeWhole(path.join(OUTPUTS, file), fs.readFileSync(path.join(SAMPLES, file)))
}

// The page draws small copies, because the server has no image tools of its own.
export function saveThumb(name, data) {
  const file = thumbPath(name)
  const match = /^data:image\/(?:webp|png);base64,([A-Za-z0-9+/=]+)$/.exec(data || '')
  if (!file || !match || match[1].length > 400000 || !folderOf(name)) return
  writeWhole(file, Buffer.from(match[1], 'base64'))
}

// Deleting moves the picture to `deleted` inside its own folder, so it can be undone.
function move(name, start, end) {
  const dir = VALID.test(name) && folderOf(name, start)
  if (!dir) throw Object.assign(new Error('That picture is no longer in its folder.'), { status: 404 })
  const from = start(dir), to = end(dir)
  fs.mkdirSync(to, { recursive: true })
  for (const item of [name, sidecar(name)]) {
    if (fs.existsSync(path.join(from, item))) fs.renameSync(path.join(from, item), path.join(to, item))
  }
}
export const deleteImage = name => move(name, dir => dir, deletedIn)
export const restoreImage = name => move(name, deletedIn, dir => dir)
