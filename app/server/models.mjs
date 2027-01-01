import fs from 'node:fs'
import path from 'node:path'
import { MODELS, readJson } from './paths.mjs'

const catalogue = readJson(new URL('./catalogue.json', import.meta.url), { models: [] }).models

const sizeOf = file => { try { return fs.statSync(file).size } catch { return -1 } }

export const fileList = model => model.files.map(file => ({ ...file, path: path.join(MODELS, file.folder || model.id, file.name) }))

export function missingFiles(model) {
  return fileList(model).filter(file => sizeOf(file.path) !== file.size)
}

export const CUSTOM = path.join(MODELS, 'custom')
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
    if (Math.abs(Date.now() - stat.mtimeMs) > 3000) ready.push(name); else copying = true
  }
  return { ready, copying }
}
const ownFiles = () => looseFiles(CUSTOM, /\.(safetensors|gguf|ckpt)$/i)
export const copyingModel = () => ownFiles().copying
// Single-file checkpoints the user dropped into models/custom.
function customModels() {
  return ownFiles().ready.map(name => ({
    id: `custom:${name}`,
    name: name.replace(/\.[^.]+$/, ''),
    summary: 'Your own model file.',
    custom: true,
    files: [],
    checkpoint: path.join(CUSTOM, name),
    canEdit: false,
    baseSize: 512,
    multiple: 64,
    modes: [{ id: 'standard', name: 'Standard', steps: 25, cfg: 7 }],
    defaultMode: 'standard',
  }))
}

export const allModels = () => [...catalogue, ...customModels()]
export const findModel = id => allModels().find(model => model.id === id)
export const isInstalled = model => model.custom ? fs.existsSync(model.checkpoint) : missingFiles(model).length === 0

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
    licenseUrl: model.licenseUrl, custom: !!model.custom, canEdit: model.canEdit,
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
