import fs from 'node:fs'
import path from 'node:path'
import { MODELS, readJson } from './paths.mjs'
import { KINDS, inspectFile } from './modelfile.mjs'

const catalogue = readJson(new URL('./catalogue.json', import.meta.url), { models: [] }).models

const sizeOf = file => { try { return fs.statSync(file).size } catch { return -1 } }

export const fileList = model => model.files.map(file => ({ ...file, path: path.join(MODELS, file.folder || model.id, file.name) }))

export function missingFiles(model) {
  return fileList(model).filter(file => sizeOf(file.path) !== file.size)
}

export const CUSTOM = path.join(MODELS, 'custom')
// A finished file from the app itself is complete, so it does not have to wait like one being copied in.
// This is remembered here, because Linux cannot always change a file's date on a Windows or USB drive.
const finished = new Map()
export const markDone = file => { try { finished.set(path.resolve(file), fs.statSync(file).mtimeMs) } catch { /* it is gone already */ } }
// Files people put in a folder themselves. One that changed a moment ago is probably still being copied.
export function looseFiles(dir, type) {
  const ready = []
  let copying = false, names = []
  try { names = fs.readdirSync(dir) } catch { /* no folder yet */ }
  for (const name of names) {
    if (!type.test(name) || name.startsWith('._')) continue
    let stat
    try { stat = fs.statSync(path.join(dir, name)) } catch { continue }
    if (!stat.isFile()) continue
    if (Math.abs(Date.now() - stat.mtimeMs) > 3000 || finished.get(path.join(dir, name)) === stat.mtimeMs) ready.push(name); else copying = true
  }
  return { ready, copying }
}
const ownFiles = () => looseFiles(CUSTOM, /\.(safetensors|gguf|ckpt)$/i)
export const copyingModel = () => ownFiles().copying
// Model files that stay where they are on this computer. Each is used from there and never copied.
export const linked = { files: [] }
// Single-file checkpoints: the ones in models/custom, and the linked ones while their drive is connected.
function customModels() {
  const own = ownFiles().ready.map(name => [`custom:${name}`, path.join(CUSTOM, name)])
  return [...own, ...linked.files.filter(file => sizeOf(file) >= 0).map(file => [`file:${file}`, file])].map(([id, file]) => customModel(id, file))
}
function customModel(id, checkpoint) {
  // Nothing can be said about a .ckpt file without running it, so it is only tried.
  const { type, family, problem } = /\.ckpt$/i.test(checkpoint) ? {} : inspectFile(checkpoint)
  return {
    id, checkpoint, family,
    name: path.basename(checkpoint).replace(/\.[^.]+$/, ''),
    summary: family && !problem ? `Your own ${KINDS[family] || ''} model.`.replace('  ', ' ') : 'Your own model file.',
    problem: type === 'lora' ? 'This is a LoRA. Move it to the models/loras folder.' : problem,
    from: id.startsWith('file:') ? path.dirname(checkpoint) : null,
    custom: true,
    files: [],
    canEdit: false,
    baseSize: family === 'sdxl' ? 1024 : 512,
    multiple: 64,
    modes: [{ id: 'standard', name: 'Standard', steps: 25, cfg: 7 }],
    defaultMode: 'standard',
  }
}

export const allModels = () => [...catalogue, ...customModels()]
export const findModel = id => allModels().find(model => model.id === id)
export const isInstalled = model => model.custom ? !model.problem && fs.existsSync(model.checkpoint) : missingFiles(model).length === 0

export function engineArgs(model) {
  // All of the models folder, because a model's own LoRA and the ones people add are in different places.
  const args = ['--lora-model-dir', MODELS]
  if (model.custom) return [...args, '--model', model.checkpoint]
  for (const file of fileList(model)) if (file.flag) args.push(file.flag, file.path)
  return [...args, ...(model.engineArgs || [])]
}

export function publicModel(model) {
  const files = model.custom ? [] : fileList(model)
  return {
    id: model.id, name: model.name, summary: model.summary, license: model.license, commercial: model.commercial,
    licenseUrl: model.licenseUrl, custom: !!model.custom, problem: model.problem, from: model.from, canEdit: model.canEdit,
    // The most memory a new picture and a photo edit take, in GB.
    needs: model.memory && { picture: Math.floor(model.memory.run * 10) / 10, edit: model.canEdit ? Math.floor(model.memory.most * 10) / 10 : null }, maxPhotos: model.maxPhotos || 0,
    baseSize: model.baseSize, multiple: model.multiple, defaultMode: model.defaultMode,
    modes: model.modes.map(({ id, name, steps }) => ({ id, name, steps })),
    size: model.custom ? Math.max(0, sizeOf(model.checkpoint)) : files.reduce((sum, file) => sum + file.size, 0),
    toDownload: model.custom ? 0 : missingFiles(model).reduce((sum, file) => sum + file.size, 0),
    // What a paused download already has, out of toDownload.
    have: model.custom ? 0 : missingFiles(model).reduce((sum, file) => sum + Math.max(0, sizeOf(`${file.path}.part`)), 0),
    installed: isInstalled(model),
  }
}
