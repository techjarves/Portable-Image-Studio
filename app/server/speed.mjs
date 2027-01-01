// The speed test: times every downloaded model on this computer and writes a short report to send back.
// It uses the same settings as the app, and keeps its pictures out of the Library.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DATA, OS, ROOT, RUNTIME, driveProblem, writeWhole } from './paths.mjs'
import * as engine from './engine.mjs'
import * as machine from './machine.mjs'
import * as studio from './studio.mjs'
import { findModel } from './models.mjs'
import { nvidiaNow, readSpecs } from './specs.mjs'

const WORDS = 'a red bicycle with a wicker basket against a yellow wall, a sign that says OPEN'
const CHANGE = 'Make the bicycle blue. Keep everything else the same.'
// Past this, one picture is enough to know the computer is slow.
const SLOW = 5 * 60000

const seconds = ms => `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s`
const gigabytes = bytes => `${(bytes / 2 ** 30).toFixed(1)} GB`
// Folder names can hold a person's name, so the report never has them.
export const clean = (text, places = [[RUNTIME, '<runtime>'], [ROOT, '<app>'], [os.homedir(), '<home>']]) => places.reduce((all, [place, name]) => place.length > 1 ? all.split(place).join(name) : all, String(text))

// The most card memory in use while something runs. Only NVIDIA's own tool gives this.
async function watchCard(work) {
  let most = 0, on = true
  const watching = (async () => { while (on) { most = Math.max(most, (await nvidiaNow())?.used || 0); await new Promise(resolve => setTimeout(resolve, 500)) } })()
  try { return { result: await work(), most } } finally { on = false; await watching }
}

export async function speedTest() {
  const folder = path.join(DATA, 'speed-test', OS), file = path.join(folder, 'result.txt'), lines = []
  // Saved after every line, so a test that is stopped halfway still has something to send.
  const write = (line = '') => { console.log(`  ${line}`); lines.push(clean(line)); writeWhole(file, lines.join('\n') + '\n') }
  const problem = error => driveProblem(error) || clean(error.message).split('\n').filter(Boolean).slice(-4).join('\n      ')

  machine.identify(engine.detectDevice())
  await studio.refreshModels()
  const specs = await readSpecs(machine.preferredEngine, machine.gpuName), nvidia = specs.kind === 'card' && await nvidiaNow()
  const all = studio.snapshot().models.sort((a, b) => (b.fit?.level === 'best') - (a.fit?.level === 'best')), ready = all.filter(model => model.installed && !model.custom)

  write('Portable Image Studio speed test')
  write()
  write(`Date       ${new Date().toISOString().slice(0, 10)}`)
  write(`System     ${OS} ${os.release()}`)
  write(`Processor  ${os.cpus()[0]?.model.trim() || 'Unknown'}`)
  write(`Memory     ${gigabytes(specs.memory)}`)
  write(`Graphics   ${machine.gpuName}${specs.card ? `, ${gigabytes(specs.card)}` : specs.kind === 'card' ? ', memory not read' : ''}${nvidia ? `, driver ${nvidia.driver}` : ''}`)
  write(`Engine     ${machine.preferredEngine || 'none'} (installed: ${machine.engines.join(', ') || 'none'}), ${machine.engineVersion}`)
  write()
  write('Labels shown in the app')
  for (const model of all) if (!model.custom) write(`  ${model.name}: ${{ best: 'Recommended', good: 'Works well', could: 'Could work', no: 'Not a fit' }[model.fit?.level] || 'no label'}${model.installed ? '' : ' (not downloaded)'}`)
  if (!ready.length) {
    write()
    write('No model is downloaded. Start the app, download the recommended one, then run this test again.')
    return
  }

  let failed = 0
  for (const { id, name, baseSize, defaultMode, modes } of specs.kind === 'processor' ? ready.slice(0, 1) : ready) {
    const model = findModel(id), base = { mode: defaultMode, width: baseSize, height: baseSize }
    write()
    write(`${name}, ${baseSize} x ${baseSize}, ${modes.find(mode => mode.id === defaultMode).steps} steps`)
    const time = async (label, key, request) => {
      const { result, most } = await (nvidia ? watchCard(() => engine.generate(model, { ...base, ...request })) : engine.generate(model, { ...base, ...request }).then(result => ({ result })))
      writeWhole(path.join(folder, `${id} ${key}.png`), result.png)
      write(`  ${label.padEnd(15)}${seconds(result.ms)}${most ? `, card memory in use ${gigabytes(most)}` : ''}`)
      return result
    }
    try {
      await engine.stopEngine()
      const start = Date.now()
      await engine.ensureModel(model)
      write(`  ${'Loading'.padEnd(15)}${seconds(Date.now() - start)}, on ${engine.activeEngine}${engine.activeEngine === machine.preferredEngine ? '' : ` because ${machine.preferredEngine} did not start`}`)
      const first = await time('First picture', 'first', { prompt: WORDS, seed: 7 })
      if (first.ms > SLOW) { write('  Slow, so the other pictures were left out.'); continue }
      await time('Second picture', 'second', { prompt: WORDS, seed: 8 })
      if (model.canEdit) await time('Photo edit', 'edit', { prompt: CHANGE, seed: 7, photos: [`data:image/png;base64,${first.png.toString('base64')}`] })
    } catch (error) { failed++; write(`  Failed: ${problem(error)}`) }
  }

  // The same search as "Find the fastest settings" in the app, which then uses what it finds.
  if (['cuda', 'vulkan'].includes(engine.activeEngine) && specs.kind !== 'processor') {
    write()
    write(`Fastest settings for ${ready[0].name}`)
    try {
      const { best, results } = await engine.tune(findModel(ready[0].id), undefined, () => {})
      for (const item of results) write(`  ${(item.args.join(' ') || 'normal').padEnd(36)}${item.ms ? seconds(item.ms) : `failed: ${problem({ message: item.error || '' })}`}${item.args === best.args ? '  <- used from now on' : ''}`)
    } catch (error) { failed++; write(`  Failed: ${problem(error)}`) }
  }
  await engine.stopEngine()
  write()
  write(failed ? `Finished with ${failed} problem${failed > 1 ? 's' : ''}.` : 'Finished.')
  console.log(`\n  Send back this whole folder, with the pictures in it:\n  ${folder}\n`)
}
