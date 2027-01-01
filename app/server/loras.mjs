// LoRA files: small add-ons that give a model a new style or character. People put them in models/loras.
import fs from 'node:fs'
import path from 'node:path'
import { MODELS } from './paths.mjs'
import { looseFiles } from './models.mjs'

export const LORAS = path.join(MODELS, 'loras')

// The list of parts at the start of a .safetensors file: their names and shapes.
function partsOf(file) {
  const open = fs.openSync(file, 'r')
  try {
    const size = Buffer.alloc(8)
    fs.readSync(open, size, 0, 8, 0)
    const length = Number(size.readBigUInt64LE())
    if (!(length > 1 && length < 5e7)) return null
    const head = Buffer.alloc(length)
    fs.readSync(open, head, 0, length, 8)
    return Object.entries(JSON.parse(head)).filter(([name]) => name !== '__metadata__').map(([name, part]) => ({ name, shape: part.shape || [] }))
  } catch { return null } finally { fs.closeSync(open) }
}

const highest = (names, pattern) => Math.max(-1, ...names.map(name => Number(pattern.exec(name)?.[1] ?? -1)))

// Which kind of model a LoRA was made for. The engine skips one that does not fit without an error, so this is checked first.
// The answer is 'sd', a built-in family, 'other' for a model the app does not have, or null when the file does not tell.
export function familyOf(parts) {
  const names = parts.map(part => part.name)
  if (names.some(name => /(^|[._])(down|up|input|output)_blocks?[._]/.test(name))) return 'sd'
  // How wide the model is that the LoRA was trained on.
  const widths = parts.filter(part => /(lora_A|lora_?\.?down)(\.default)?\.weight$/.test(part.name) && part.shape.length === 2).map(part => part.shape[1])
  if (!widths.length) return null
  const has = width => widths.includes(width)
  const single = highest(names, /single_(?:transformer_)?blocks[._](\d+)/), double = highest(names, /(?:^|[._])(?:double_blocks|(?<!single_)transformer_blocks)[._](\d+)/)
  if (/(^|[._])(layers|noise_refiner|context_refiner)[._]\d+/.test(names.join('\n').slice(0, 4000)) && has(3840)) return 'z-image'
  if (single >= 0 || names.some(name => /double_blocks/.test(name))) return has(3072) && single < 20 && double < 5 ? 'flux2-klein-4b' : 'other'
  if (double >= 0) return has(4096) ? 'qwen-image-2.1' : 'other'
  return null
}

const known = new Map()
function family(file, { size, mtimeMs }) {
  const key = `${file}|${size}|${mtimeMs}`
  if (!known.has(key)) { const parts = partsOf(file); known.set(key, parts ? familyOf(parts) : 'broken') }
  return known.get(key)
}

export const copyingLora = () => looseFiles(LORAS, /\.safetensors$/i).copying
const nameOf = file => file.replace(/\.[^.]+$/, '')
export const listLoras = () => looseFiles(LORAS, /\.safetensors$/i).ready.map(file => {
  const full = path.join(LORAS, file), stat = fs.statSync(full)
  return { file, name: nameOf(file), size: stat.size, family: family(full, stat) }
}).sort((a, b) => a.name.localeCompare(b.name))

// true or false when it is known, and null when only trying can tell.
export const loraFits = (lora, model) => lora.family === null ? null : lora.family === (model.custom ? 'sd' : model.family)
