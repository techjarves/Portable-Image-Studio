// LoRA files: small add-ons that give a model a new style or character. People put them in models/loras.
import fs from 'node:fs'
import path from 'node:path'
import { MODELS } from './paths.mjs'
import { inspectFile } from './modelfile.mjs'
import { looseFiles } from './models.mjs'

export const LORAS = path.join(MODELS, 'loras')
export const copyingLora = () => looseFiles(LORAS, /\.safetensors$/i).copying
export const listLoras = () => looseFiles(LORAS, /\.safetensors$/i).ready.map(file => {
  const full = path.join(LORAS, file), stat = fs.statSync(full), { type, family } = inspectFile(full, stat)
  return { file, name: file.replace(/\.[^.]+$/, ''), size: stat.size, family: type === 'lora' ? family : 'broken' }
}).sort((a, b) => a.name.localeCompare(b.name))

// true or false when it is known, and null when only trying can tell.
export function loraFits({ family }, model) {
  if (family === null) return null
  if (!model.custom) return family === model.family
  if (family === 'sd' || !model.family) return /^sd/.test(family) ? null : false
  return family === model.family
}
