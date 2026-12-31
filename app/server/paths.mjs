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

for (const dir of [MODELS, path.join(MODELS, 'custom'), OUTPUTS, DATA]) fs.mkdirSync(dir, { recursive: true })

export function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}

// Write beside the target and rename, so pulling the drive out never leaves half a file.
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2))
  fs.renameSync(temp, file)
}
