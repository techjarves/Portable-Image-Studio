// Tells what is inside a model file from its start, without reading or loading the rest.
import fs from 'node:fs'

const LIMIT = 64 << 20
export const KINDS = { sd1: 'Stable Diffusion 1.5', sd2: 'Stable Diffusion 2', sdxl: 'Stable Diffusion XL' }

// Both readers give the names and shapes of the parts, or how many bytes they need to go on.
function safetensors(start, size) {
  if (start.length < 8) return { need: 8 }
  const length = Number(start.readBigUInt64LE()), from = 8 + length
  if (!(length > 1 && from <= LIMIT && from <= size) || (start.length > 8 && start[8] !== 0x7b)) return null
  if (start.length < from) return { need: from }
  const parts = []
  let end = 0
  for (const [name, part] of Object.entries(JSON.parse(start.subarray(8, from)))) {
    if (name === '__metadata__') continue
    if (!Array.isArray(part?.shape) || !Array.isArray(part.data_offsets)) return null
    end = Math.max(end, part.data_offsets[1])
    parts.push({ name, shape: part.shape })
  }
  return { parts, whole: from + end <= size }
}

const WIDTHS = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 }
function gguf(start, size) {
  let at = 4
  const take = count => { if (!(count >= 0 && at + count <= LIMIT)) throw new Error('not a model'); if (at + count > start.length) throw Object.assign(new Error('more'), { more: true }); at += count; return at - count }
  const u32 = () => start.readUInt32LE(take(4)), u64 = () => { const where = take(8); return Number(start.readBigUInt64LE(where)) }
  const text = () => { const length = u64(), from = take(length); return start.toString('utf8', from, from + length) }
  const skip = type => {
    if (type === 8) return void take(u64())
    if (type !== 9) return void take(WIDTHS[type] ?? NaN)
    const inner = u32(), count = u64()
    if (WIDTHS[inner]) take(count * WIDTHS[inner]); else for (let i = 0; i < count; i++) skip(inner)
  }
  try {
    u32()
    const count = u64(), facts = u64(), parts = []
    if (count > 1e5 || facts > 1e5) return null
    for (let i = 0; i < facts; i++) { text(); skip(u32()) }
    let last = 0
    for (let i = 0; i < count; i++) {
      const name = text(), sides = u32(), shape = []
      if (sides > 8) return null
      for (let side = 0; side < sides; side++) shape.unshift(u64())
      u32()
      last = Math.max(last, u64())
      parts.push({ name, shape })
    }
    return { parts, whole: at + last < size }
  } catch (error) { return error.more && start.length < Math.min(LIMIT, size) ? { need: Math.min(LIMIT, size, start.length * 4) } : null }
}
function parse(start, size) {
  if (start.length < 8) return size < 8 ? null : { need: 8 }
  try { return start.toString('latin1', 0, 4) === 'GGUF' ? (start.length < 1 << 20 && start.length < size ? { need: Math.min(1 << 20, size) } : gguf(start, size)) : safetensors(start, size) } catch { return null }
}

const highest = (names, pattern) => Math.max(-1, ...names.map(name => Number(pattern.exec(name)?.[1] ?? -1)))
const WORDS = { 768: 'sd1', 1024: 'sd2', 2048: 'sdxl' }

// Which kind of model a LoRA was made for. The engine skips one that does not fit without an error, so this is checked first.
// The answer is 'sd' or one kind of it, a built-in family, 'other' for a model the app does not have, or null when the file does not tell.
export function familyOf(parts) {
  const names = parts.map(part => part.name)
  const downs = parts.filter(part => /(lora_A|lora_?\.?down)(\.default)?\.weight$/.test(part.name) && part.shape.length === 2)
  if (names.some(name => /(^|[._])(down|up|input|output)_blocks?[._]/.test(name))) return WORDS[downs.find(part => /attn2[._]to_k/.test(part.name))?.shape[1]] || 'sd'
  // How wide the model is that the LoRA was trained on.
  const has = width => downs.some(part => part.shape[1] === width)
  if (!downs.length) return null
  const single = highest(names, /single_(?:transformer_)?blocks[._](\d+)/), double = highest(names, /(?:^|[._])(?:double_blocks|(?<!single_)transformer_blocks)[._](\d+)/)
  if (names.some(name => /(^|[._])(layers|noise_refiner|context_refiner)[._]\d+/.test(name)) && has(3840)) return 'z-image'
  if (single >= 0 || names.some(name => /double_blocks/.test(name))) return has(3072) && single < 20 && double < 5 ? 'flux2-klein-4b' : 'other'
  if (double >= 0) return has(4096) ? 'qwen-image-2.1' : 'other'
  return null
}

// { type: 'model' or 'lora', family } for a file the app can use, or { problem } that says why not.
export function classify(parts) {
  const names = parts.map(part => part.name), some = pattern => names.some(name => pattern.test(name))
  if (some(/lora_[AB]\b|lora_?\.?(down|up)\b|lora_(unet|te\d?)_|\.(lokr|hada)_/)) return { type: 'lora', family: familyOf(parts) }
  const draws = some(/^model\.diffusion_model\.input_blocks\./), reads = some(/^(cond_stage_model|conditioner\.embedders)\./), finishes = some(/^first_stage_model\./)
  if (draws && reads && finishes) {
    const family = WORDS[parts.find(part => /input_blocks\.\d+\.1\.transformer_blocks\.0\.attn2\.to_k\.weight$/.test(part.name))?.shape[1]]
    return family ? { type: 'model', family } : { problem: 'This kind of Stable Diffusion model is not supported.' }
  }
  if (draws || some(/^(down_blocks|conv_in)\./)) return { problem: 'This file holds only one part of a model. Choose the all-in-one version, often called a checkpoint.' }
  if (some(/double_blocks|transformer_blocks|joint_blocks|^(model\.diffusion_model\.)?(layers|blocks)\./)) return { problem: 'This is not a Stable Diffusion 1.5, 2 or XL model. For Qwen, FLUX and Z-Image, use the ones in the list.' }
  return { problem: 'This is not a picture model. It may be one part of a model, such as its VAE or text encoder.' }
}

const NOT_ONE = 'This is not a proper .safetensors or .gguf model file.'
const judge = found => !found ? { problem: NOT_ONE } : !found.whole ? { problem: 'This file is not complete. Download it again.' } : classify(found.parts)

// `read` gives the first bytes of a file, from a link.
export async function inspect(read, size) {
  let found = { need: 8 }
  while (found?.need) {
    const start = await read(found.need)
    if (start.length < found.need) return { problem: NOT_ONE }
    found = parse(start, size)
  }
  return judge(found)
}

const seen = new Map()
export function inspectFile(file, stat = fs.statSync(file)) {
  const key = `${file}|${stat.size}|${stat.mtimeMs}`
  if (seen.has(key)) return seen.get(key)
  let found = { need: 8 }, open
  try {
    open = fs.openSync(file, 'r')
    while (found?.need) {
      const start = Buffer.alloc(Math.min(found.need, stat.size))
      const got = fs.readSync(open, start, 0, start.length, 0)
      found = got < found.need ? null : parse(start, stat.size)
    }
  } catch { return { problem: 'This file cannot be read.' } } finally { if (open !== undefined) fs.closeSync(open) }
  const answer = judge(found)
  seen.set(key, answer)
  return answer
}
