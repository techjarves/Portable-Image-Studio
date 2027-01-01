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
// A file that changed a moment ago is probably still being copied.
const settled = file => { try { const stat = fs.statSync(file); return stat.isFile() && Math.abs(Date.now() - stat.mtimeMs) > 3000 } catch { return false } }
const ownFiles = () => { try { return fs.readdirSync(CUSTOM).filter(name => /\.(safetensors|gguf|ckpt)$/i.test(name) && !name.startsWith('._')) } catch { return [] } }
export const copyingModel = () => ownFiles().some(name => { const file = path.join(CUSTOM, name); return sizeOf(file) >= 0 && fs.statSync(file).isFile() && !settled(file) })
// Single-file checkpoints the user dropped into models/custom.
function customModels() {
  return ownFiles().filter(name => settled(path.join(CUSTOM, name))).map(name => ({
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
  if (model.custom) return ['--model', model.checkpoint]
  const args = ['--lora-model-dir', path.join(MODELS, model.id)]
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
