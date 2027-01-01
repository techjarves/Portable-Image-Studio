import path from 'node:path'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
export const OS = process.env.PIS_OS || { win32: 'windows', linux: 'linux', darwin: 'mac' }[process.platform]
export const RUNTIME = process.env.PIS_RUNTIME_DIR || path.join(ROOT, 'runtime', OS)
export const MODELS = path.join(ROOT, 'models')
export const OUTPUTS = path.join(ROOT, 'outputs')
export const DATA = path.join(ROOT, 'data')
export const UI = path.join(ROOT, 'app', 'ui')
export const SAMPLES = path.join(ROOT, 'app', 'samples')

for (const dir of [MODELS, path.join(MODELS, 'custom'), path.join(MODELS, 'loras'), OUTPUTS, DATA]) fs.mkdirSync(dir, { recursive: true })

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

// Write beside the target and rename, so a full or unplugged drive never leaves half a file.
export function writeWhole(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  try { fs.writeFileSync(temp, data); fs.renameSync(temp, file) } catch (error) {
    try { fs.rmSync(temp, { force: true }) } catch { /* the drive is gone */ }
    throw error
  }
}
export const writeJson = (file, value) => writeWhole(file, JSON.stringify(value, null, 2))

// What to tell the person when the drive, and not the app, is the problem.
export function driveProblem(error) {
  if (error.code === 'ENOSPC' || error.code === 'EDQUOT') return 'The drive is full. Free some space, then try again.'
  if (['EROFS', 'EACCES', 'EPERM', 'EIO', 'ENXIO', 'ENODEV', 'ENOENT'].includes(error.code) && error.path) return 'The app cannot write to its drive. Check that it is connected and not locked.'
  return ''
}
