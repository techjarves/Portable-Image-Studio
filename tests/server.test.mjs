// Runs the server modules from a temporary copy, against a local download server that misbehaves on purpose.
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const source = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'app', 'server')
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'image studio test ')))
fs.cpSync(source, path.join(root, 'app', 'server'), { recursive: true })
fs.mkdirSync(path.join(root, 'app', 'ui'), { recursive: true })
fs.writeFileSync(path.join(root, 'app', 'ui', 'index.html'), 'hello')
const load = name => import(pathToFileURL(path.join(root, 'app', 'server', name)))

const content = crypto.randomBytes(3_000_000)
const sha256 = crypto.createHash('sha256').update(content).digest('hex')
let requests = []
const server = http.createServer((req, res) => {
  requests.push(req.headers.range || 'full')
  if (req.url === '/moved') return res.writeHead(302, { Location: '/file' }).end()
  const from = Number(/bytes=(\d+)-/.exec(req.headers.range)?.[1] || 0)
  const body = content.subarray(from)
  if (req.url === '/ignores-range') return res.writeHead(200, { 'Content-Length': content.length }).end(content)
  res.writeHead(from ? 206 : 200, { 'Content-Length': body.length })
  if (req.url === '/drops' && requests.length === 1) return res.write(body.subarray(0, 1_000_000), () => setTimeout(() => res.destroy(), 100))
  if (req.url === '/slow') { res.write(body.subarray(0, 500_000)); return }
  res.end(body)
})
let base
before(async () => { await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}` })
after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }) })

const model = (id, route, sum = sha256) => ({ id, files: [{ name: 'model.bin', url: base + route, size: content.length, sha256: sum }] })
const saved = id => path.join(root, 'models', id, 'model.bin')

test('a download that drops continues where it stopped', async () => {
  const { startDownload } = await load('downloads.mjs')
  requests = []
  await startDownload(model('drops', '/drops'), () => {})
  assert.deepEqual(fs.readFileSync(saved('drops')), content)
  assert.equal(requests.length, 2)
  assert.match(requests[1], /^bytes=[1-9]/)
  assert.ok(!fs.existsSync(`${saved('drops')}.part`))
})

test('a weak connection that keeps dropping still finishes', async () => {
  const { startDownload, retry } = await load('downloads.mjs')
  retry.wait = 5
  requests = []
  const big = crypto.randomBytes(9_000_000), weak = http.createServer((req, res) => {
    requests.push(1)
    const from = Number(/bytes=(\d+)-/.exec(req.headers.range)?.[1] || 0)
    res.writeHead(from ? 206 : 200, { 'Content-Length': big.length - from })
    if (big.length - from <= 1_100_000) return res.end(big.subarray(from))
    res.write(big.subarray(from, from + 1_100_000), () => setTimeout(() => res.destroy(), 30))
  })
  await new Promise(resolve => weak.listen(0, '127.0.0.1', resolve))
  try {
    await startDownload({ id: 'weak', files: [{ name: 'model.bin', url: `http://127.0.0.1:${weak.address().port}/`, size: big.length, sha256: crypto.createHash('sha256').update(big).digest('hex') }] }, () => {})
  } finally { weak.closeAllConnections(); weak.close() }
  assert.deepEqual(fs.readFileSync(saved('weak')), big)
  assert.ok(requests.length > 5)
})

test('a server without resume support restarts the file', async () => {
  const { startDownload } = await load('downloads.mjs')
  fs.mkdirSync(path.dirname(saved('restart')), { recursive: true })
  fs.writeFileSync(`${saved('restart')}.part`, content.subarray(0, 1000))
  await startDownload(model('restart', '/ignores-range'), () => {})
  assert.deepEqual(fs.readFileSync(saved('restart')), content)
})

test('a resumed download follows a redirect and still asks for the rest only', async () => {
  const { startDownload } = await load('downloads.mjs')
  fs.mkdirSync(path.dirname(saved('moved')), { recursive: true })
  fs.writeFileSync(`${saved('moved')}.part`, content.subarray(0, 1000))
  requests = []
  await startDownload(model('moved', '/moved'), () => {})
  assert.deepEqual(fs.readFileSync(saved('moved')), content)
  assert.deepEqual(requests, ['bytes=1000-', 'bytes=1000-'])
})

test('a stopped download keeps its part and never looks installed', async () => {
  const { startDownload, cancelDownload } = await load('downloads.mjs')
  const { missingFiles } = await load('models.mjs')
  const item = model('stopped', '/slow')
  const running = startDownload(item, () => {})
  await assert.rejects(startDownload(item, () => {}), /already running/)
  setTimeout(cancelDownload, 500)
  await assert.rejects(running, error => error.cancelled)
  assert.equal(fs.statSync(`${saved('stopped')}.part`).size, 500_000)
  assert.equal(missingFiles(item).length, 1)
})

test('a damaged file is never installed', { timeout: 60000 }, async () => {
  const { retry } = await load('downloads.mjs')
  retry.wait = 20
  const { startDownload } = await load('downloads.mjs')
  requests = []
  await assert.rejects(startDownload(model('damaged', '/file', '0'.repeat(64)), () => {}), /damaged/)
  assert.equal(requests.length, 2)
  assert.ok(!fs.existsSync(saved('damaged')))
  assert.ok(!fs.existsSync(`${saved('damaged')}.part`))
})

test('a full drive leaves nothing half saved and is explained', async () => {
  const gallery = await load('gallery.mjs'), { driveProblem } = await load('paths.mjs')
  const before = fs.existsSync(path.join(root, 'outputs')) ? fs.readdirSync(path.join(root, 'outputs')) : []
  const write = fs.writeFileSync
  // The picture fits and its details do not.
  fs.writeFileSync = (file, ...rest) => { if (String(file).includes('.json')) throw Object.assign(new Error('full'), { code: 'ENOSPC', path: file }); return write(file, ...rest) }
  try { assert.throws(() => gallery.saveImage(Buffer.from('x'), { seed: 99 }), error => /drive is full/.test(driveProblem(error))) } finally { fs.writeFileSync = write }
  assert.deepEqual(fs.readdirSync(path.join(root, 'outputs')), before)
  assert.equal(driveProblem(Object.assign(new Error('no network'), { code: 'ENOTFOUND' })), '')
})

test('pictures can be saved, deleted and restored, and nothing else can be reached', async () => {
  const gallery = await load('gallery.mjs')
  const first = gallery.saveImage(Buffer.from('one'), { seed: 7, prompt: 'a kite' })
  const second = gallery.saveImage(Buffer.from('two'), { seed: 7, prompt: 'a kite' })
  fs.writeFileSync(path.join(root, 'outputs', `._${first.file}`), 'junk')
  assert.notEqual(first.file, second.file)
  assert.equal(gallery.listImages().length, 2)
  gallery.deleteImage(first.file)
  assert.equal(gallery.listImages().length, 1)
  gallery.restoreImage(first.file)
  assert.equal(gallery.listImages().find(item => item.file === first.file).prompt, 'a kite')
  assert.equal(gallery.imagePath('../data/settings.json'), null)
  assert.throws(() => gallery.deleteImage('../../windows.bat'))
})

test('pictures made in another time zone are in the right order', async () => {
  const gallery = await load('gallery.mjs'), outputs = path.join(root, 'outputs')
  const names = ['20300101-180000-1.png', '20300101-123100-2.png', '20300101-123200-3.png']
  const created = ['2030-01-01T12:30:00.000Z', '2030-01-01T12:31:00.000Z', null]
  names.forEach((name, n) => {
    fs.writeFileSync(path.join(outputs, name), 'x')
    if (created[n]) fs.writeFileSync(path.join(outputs, name.replace('.png', '.json')), JSON.stringify({ created: created[n] }))
  })
  const order = gallery.listImages().map(image => image.file).filter(name => names.includes(name))
  for (const name of names) for (const file of [name, name.replace('.png', '.json')]) fs.rmSync(path.join(outputs, file), { force: true })
  assert.ok(order.indexOf(names[1]) < order.indexOf(names[0]))
  assert.equal(order.length, 3)
})

test('a chosen pictures folder is used, and earlier pictures stay in reach', async () => {
  const gallery = await load('gallery.mjs')
  const outputs = path.join(root, 'outputs'), chosen = path.join(root, 'my pictures'), away = path.join(root, 'unplugged')
  const count = gallery.listImages().length
  const old = gallery.saveImage(Buffer.from('old'), { seed: 8, prompt: 'old' })
  fs.mkdirSync(chosen)
  gallery.checkFolder(chosen)
  assert.deepEqual(fs.readdirSync(chosen), [])
  gallery.useFolders(chosen)
  const fresh = gallery.saveImage(Buffer.from('new'), { seed: 8, prompt: 'new' })
  assert.notEqual(fresh.file, old.file)
  assert.ok(fs.existsSync(path.join(chosen, fresh.file)))
  assert.equal(gallery.listImages().length, count + 2)
  for (const [image, dir] of [[old, outputs], [fresh, chosen]]) {
    assert.equal(gallery.imagePath(image.file), path.join(dir, image.file))
    gallery.deleteImage(image.file)
    assert.ok(fs.existsSync(path.join(dir, 'deleted', image.file)))
    gallery.restoreImage(image.file)
    assert.ok(fs.existsSync(path.join(dir, image.file)))
  }
  // Back to outputs: the pictures in the other folder are still shown.
  gallery.useFolders(null, [chosen])
  assert.equal(gallery.listImages().length, count + 2)
  // A folder on a drive that is gone is not created again, and nothing is lost.
  gallery.useFolders(away)
  const safe = gallery.saveImage(Buffer.from('safe'), { seed: 9 })
  assert.ok(fs.existsSync(path.join(outputs, safe.file)))
  assert.ok(!fs.existsSync(away))
  assert.throws(() => gallery.checkFolder(away))
  gallery.useFolders(null)
})

test('the server answers only its own page', async () => {
  const child = spawn(process.execPath, [path.join(root, 'app', 'server', 'main.mjs')], { env: { ...process.env, PIS_NO_BROWSER: '1', PIS_PORT: '41977', PIS_UPDATE_URL: '' } })
  try {
    const url = await new Promise((resolve, reject) => {
      let text = ''
      child.stdout.on('data', data => { text += data; const found = /http:\/\/127[^\s]+/.exec(text); if (found) resolve(found[0]) })
      child.once('exit', () => reject(new Error('The server stopped early.')))
    })
    const status = (route, headers = {}, method = 'GET') => new Promise(resolve => http.request(url + route, { method, headers }, res => { res.resume(); resolve(res.statusCode) }).end())
    const type = { 'Content-Type': 'application/json' }
    assert.equal(await status('/'), 200)
    assert.equal(await status('/api/state'), 200)
    assert.equal(await status('/api/state', { Host: 'evil.example' }), 403)
    assert.equal(await status('/api/state', { 'Sec-Fetch-Site': 'cross-site' }), 403)
    assert.equal(await status('/api/notice/clear', { ...type, Origin: 'https://evil.example' }, 'POST'), 403)
    assert.equal(await status('/api/notice/clear', { 'Content-Type': 'text/plain' }, 'POST'), 403)
    assert.equal(await status('/api/notice/clear', { ...type, Origin: url }, 'POST'), 200)
    assert.equal(await status('/api/unload', { ...type, Origin: url }, 'POST'), 200)
    assert.equal((await (await fetch(url + '/api/state')).json()).loaded, null)
    assert.equal(await status('/..%2fserver%2fmain.mjs'), 404)
  } finally { child.kill() }
})

test('a new copy starts with the sample pictures, and only once', () => {
  const fresh = path.join(root, 'fresh copy'), pictures = () => { try { return fs.readdirSync(path.join(fresh, 'outputs')).filter(name => name.endsWith('.png')) } catch { return [] } }
  fs.cpSync(path.join(source, '..', 'server'), path.join(fresh, 'app', 'server'), { recursive: true })
  fs.cpSync(path.join(source, '..', 'samples'), path.join(fresh, 'app', 'samples'), { recursive: true })
  const start = () => execFileSync(process.execPath, ['--input-type=module', '-e', `
    const load = name => import(${JSON.stringify(pathToFileURL(path.join(fresh, 'app', 'server') + path.sep).href)} + name)
    ;(await load('studio.mjs')).addSamples()
    console.log(JSON.stringify((await load('gallery.mjs')).listImages()))`], { encoding: 'utf8' })
  const shown = JSON.parse(start())
  assert.equal(shown.length, 5)
  assert.ok(shown.every(item => item.prompt && item.modelName && item.width))
  // Deleted samples do not come back.
  for (const name of pictures()) fs.rmSync(path.join(fresh, 'outputs', name))
  assert.equal(JSON.parse(start()).length, 0)
  // Someone who already has pictures gets none.
  fs.rmSync(path.join(fresh, 'data', 'settings.json'))
  fs.writeFileSync(path.join(fresh, 'outputs', '20270101-120000-1.png'), 'mine')
  assert.equal(JSON.parse(start()).length, 1)
})

test('the first-time tips stay away once they are seen', async () => {
  const studio = await load('studio.mjs')
  studio.updateSettings({ tipsSeen: true })
  studio.updateSettings({ theme: 'dark' })
  assert.equal(studio.snapshot().settings.tipsSeen, true)
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data', 'settings.json'))).tipsSeen, true)
})

test('model loading is reported as one rising share of all its parts', async () => {
  const { loadMeter } = await load('engine.mjs')
  const seen = []
  const read = loadMeter(part => seen.push(Math.round(part * 100)))
  read('[I] Diffusion model weights: 4000.00 MiB --- a.cpp:1\n[I] Conditioner model weights: 5000.00 MiB\n[I] VAE weights: 1000.00 MiB\n')
  read('\r  |####      | 100/200 - 542.69MB/s\u001b[K\r  |##########| 200/200 - 1.10GB/s\u001b[K\n[I] loading tensors completed, taking 4.65s\n')
  read('\r  |#####     | 375/750 - 900.00MB/s\u001b[K\n[I] loading tensors completed\n[I] loading tensors completed\n')
  assert.deepEqual(seen, [20, 40, 65, 90, 100])
})

test('the memory a model takes is read from the engine and the graphics card', async () => {
  const { modelMemory } = await load('engine.mjs'), { nvidiaMemory: cardMemory } = await load('specs.mjs')
  assert.equal(modelMemory('[I] Diffusion model weights: 4000.50 MiB --- a.cpp:1\n[I] Conditioner model weights: 5000.00 MiB\n[I] VAE weights: 999.50 MiB\n'), 10000 * 1048576)
  assert.equal(modelMemory('nothing here'), 0)
  assert.equal(cardMemory('12282\r\n'), 12282 * 1048576)
  assert.equal(cardMemory('24564\n24564\n'), 24564 * 1048576)
  assert.equal(cardMemory('12282\n24564\n'), null)
  assert.equal(cardMemory('[N/A]\n'), null)
  assert.equal(cardMemory(''), null)
})

test('every kind of computer gets the right labels', async () => {
  const { advise } = await load('fit.mjs'), { allModels } = await load('models.mjs')
  const Q = 'qwen-image-2.1', F = 'flux2-klein-4b', S = 'flux2-klein-4b-small', Z = 'z-image-turbo'
  const check = (name, kind, engine, memory, card, expected) => {
    const { list, fits, recommended } = advise(allModels(), { kind, engine, memory: memory * 2 ** 30, card: card && card * 2 ** 30 })
    assert.deepEqual(Object.fromEntries(list.map(({ id }) => [id, id === recommended ? 'best' : fits.get(id)?.level])), expected, name)
  }
  check('8 GB Mac', 'shared', 'metal', 8, null, { [Q]: 'no', [F]: 'could', [S]: 'best', [Z]: 'could' })
  const args = (id, gb) => advise(allModels(), { kind: 'shared', engine: 'metal', memory: gb * 2 ** 30, card: null }).fits.get(id).args.join(' ')
  assert.equal(args(S, 8), '--max-vram 3 --params-backend disk')
  assert.equal(args(Q, 16), '--max-vram 7 --params-backend disk')
  assert.equal(args(F, 16) + args(Q, 24), '')
  check('16 GB Mac', 'shared', 'metal', 16, null, { [Q]: 'could', [F]: 'best', [S]: 'good', [Z]: 'good' })
  check('12 GB of shared memory', 'shared', 'vulkan', 11.7, null, { [Q]: 'could', [F]: 'best', [S]: 'good', [Z]: 'could' })
  check('18 GB Mac', 'shared', 'metal', 18, null, { [Q]: 'could', [F]: 'best', [S]: 'good', [Z]: 'good' })
  check('24 GB Mac', 'shared', 'metal', 24, null, { [Q]: 'best', [F]: 'good', [S]: 'good', [Z]: 'good' })
  check('64 GB Mac', 'shared', 'metal', 64, null, { [Q]: 'best', [F]: 'good', [S]: 'good', [Z]: 'good' })
  check('4 GB card', 'card', 'cuda', 15.8, 4, { [Q]: 'could', [F]: 'could', [S]: 'best', [Z]: 'could' })
  check('6 GB card', 'card', 'cuda', 15.8, 5.997, { [Q]: 'could', [F]: 'could', [S]: 'best', [Z]: 'could' })
  check('8 GB card', 'card', 'cuda', 15.8, 7.996, { [Q]: 'could', [F]: 'best', [S]: 'good', [Z]: 'good' })
  check('12 GB card', 'card', 'vulkan', 31.8, 11.98, { [Q]: 'could', [F]: 'best', [S]: 'good', [Z]: 'good' })
  check('16 GB card', 'card', 'cuda', 31.8, 15.99, { [Q]: 'best', [F]: 'good', [S]: 'good', [Z]: 'good' })
  check('2 GB card', 'card', 'cuda', 15.8, 2, { [Q]: 'no', [F]: 'no', [S]: 'no', [Z]: 'no' })
  check('built-in graphics, 8 GB', 'shared', 'vulkan', 7.7, null, { [Q]: 'no', [F]: 'could', [S]: 'best', [Z]: 'could' })
  check('built-in graphics, 32 GB', 'shared', 'vulkan', 31.3, null, { [Q]: 'could', [F]: 'best', [S]: 'good', [Z]: 'could' })
  check('processor, 16 GB', 'processor', 'cpu', 15.5, null, { [Q]: 'no', [F]: 'best', [S]: 'could', [Z]: 'could' })
  check('processor, 8 GB', 'processor', 'cpu', 7.7, null, { [Q]: 'no', [F]: 'no', [S]: 'best', [Z]: 'no' })
  check('card of unknown size', 'card', 'vulkan', 31.8, null, { [Q]: undefined, [F]: undefined, [S]: undefined, [Z]: undefined })
})

test('the kind of graphics is known from its name on every system', async () => {
  const { kindOf } = await load('specs.mjs')
  assert.equal(kindOf('metal', 'Apple M5 Pro'), 'shared')
  assert.equal(kindOf('cuda', 'NVIDIA GeForce RTX 3060'), 'card')
  assert.equal(kindOf('cpu', 'AMD Ryzen 7'), 'processor')
  for (const name of ['AMD Radeon RX 7800 XT (RADV NAVI32)', 'AMD Radeon(TM) RX 6600', 'Intel(R) Arc(TM) A770 Graphics', 'Intel(R) Arc(tm) B580 Graphics (BMG G21)', 'AMD Radeon RX Vega 64', 'AMD Radeon Pro W6600', 'NVIDIA GeForce GTX 1070', 'Intel(R) Arc(TM) Pro B50 Graphics']) assert.equal(kindOf('vulkan', name), 'card', name)
  for (const name of ['AMD Radeon(TM) Graphics', 'AMD Radeon 780M Graphics (RADV PHOENIX)', 'AMD Radeon RX Vega 11 Graphics (RADV RAVEN)', 'Intel(R) UHD Graphics 770', 'Intel(R) Iris(R) Xe Graphics', 'Intel(R) Arc(TM) Graphics', 'Intel(R) Arc(TM) 140V GPU (16GB)']) assert.equal(kindOf('vulkan', name), 'shared', name)
  assert.equal(kindOf('vulkan', 'llvmpipe (LLVM 19.1.0, 256 bits)'), 'processor')
})

test('graphics memory is read from each system', async () => {
  const { nvidiaMemory, registryMemory, linuxMemory } = await load('specs.mjs'), gb = 2 ** 30
  assert.equal(nvidiaMemory('8188\r\n'), 8188 * 1048576)
  assert.equal(nvidiaMemory('8188\n24564\n'), null)
  assert.equal(nvidiaMemory('[N/A]\n'), null)
  const key = 'HKEY_LOCAL_MACHINE\\SYSTEM\\Class\\{4d36e968}\\000'
  const names = `\r\n${key}0\r\n    DriverDesc    REG_SZ    Intel(R) UHD Graphics\r\n\r\n${key}1\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7800 XT\r\n\r\nEnd of search: 2 match(es) found.\r\n`
  const sizes = `\r\n${key}0\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x8000000\r\n\r\n${key}1\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x3ff000000\r\n\r\nEnd of search: 2 match(es) found.\r\n`
  assert.equal(registryMemory(names, sizes, 'AMD Radeon RX 7800 XT'), 0x3ff000000)
  assert.equal(registryMemory(names, sizes, 'Something else'), null)
  assert.equal(registryMemory('', '', 'AMD Radeon RX 7800 XT'), null)
  const drm = path.join(root, 'drm'), card = (name, files) => { fs.mkdirSync(path.join(drm, name, 'device'), { recursive: true }); for (const [file, text] of Object.entries(files)) fs.writeFileSync(path.join(drm, name, 'device', file), text) }
  assert.equal(linuxMemory(drm), null)
  card('card0', { vendor: '0x1002\n', mem_info_vram_total: `${512 * 1048576}\n` })
  assert.equal(linuxMemory(drm), null)
  card('card1', { vendor: '0x8086\n', resource: '0x0000000080000000 0x0000000080ffffff 0x0000000000140204\n0x0000000000000000 0x0000000000000000 0x0000000000000000\n0x0000004000000000 0x00000042ffffffff 0x000000000014220c\n' })
  assert.equal(linuxMemory(drm), 12 * gb)
})

test('a model file put in the folder shows up by itself once it is copied, and goes away again', async () => {
  const { lookForModels } = await load('studio.mjs'), { CUSTOM } = await load('models.mjs')
  fs.mkdirSync(CUSTOM, { recursive: true })
  const file = path.join(CUSTOM, 'my model.safetensors'), names = async () => (await lookForModels()).own.map(model => model.name)
  assert.deepEqual(await names(), [])
  fs.writeFileSync(file, 'x')
  fs.writeFileSync(path.join(CUSTOM, 'notes.txt'), 'x')
  fs.mkdirSync(path.join(CUSTOM, 'folder.gguf'))
  assert.deepEqual(await names(), [], 'still being copied')
  assert.equal((await lookForModels()).copying, true)
  for (const name of fs.readdirSync(CUSTOM)) fs.utimesSync(path.join(CUSTOM, name), new Date(1e12), new Date(1e12))
  assert.deepEqual(await names(), ['my model'])
  assert.equal((await lookForModels()).copying, false)
  fs.rmSync(CUSTOM, { recursive: true })
  assert.deepEqual(await names(), [])
})

test('a LoRA is offered only for the models it was made for', async () => {
  const { LORAS, listLoras, loraFits } = await load('loras.mjs'), { familyOf } = await load('modelfile.mjs'), { findModel, markDone } = await load('models.mjs')
  const part = (name, width) => ({ name: `${name}.lora_A.weight`, shape: [16, width] })
  assert.equal(familyOf([part('transformer.transformer_blocks.27.attn.to_k', 4096)]), 'qwen-image-2.1')
  assert.equal(familyOf([part('diffusion_model.double_blocks.4.img_attn.qkv', 3072), part('diffusion_model.single_blocks.19.linear1', 3072)]), 'flux2-klein-4b')
  assert.equal(familyOf([part('diffusion_model.double_blocks.18.img_attn.qkv', 3072)]), 'other', 'an older FLUX')
  assert.equal(familyOf([part('transformer.transformer_blocks.40.attn.to_q', 3072)]), 'other', 'the first Qwen Image')
  assert.equal(familyOf([part('diffusion_model.layers.3.attention.to_q', 3840)]), 'z-image')
  assert.equal(familyOf([{ name: 'lora_unet_down_blocks_0_proj_in.lora_down.weight', shape: [16, 320] }]), 'sd')
  assert.equal(familyOf([{ name: 'strange', shape: [1] }]), null)
  fs.mkdirSync(LORAS, { recursive: true })
  const head = Buffer.from(JSON.stringify({ 'diffusion_model.double_blocks.0.img_attn.qkv.lora_A.weight': { dtype: 'F16', shape: [16, 3072], data_offsets: [0, 0] } })), size = Buffer.alloc(8)
  size.writeBigUInt64LE(BigInt(head.length))
  fs.writeFileSync(path.join(LORAS, 'paint.safetensors'), Buffer.concat([size, head]))
  fs.writeFileSync(path.join(LORAS, 'damaged.safetensors'), 'not a LoRA')
  // A file that just changed has to wait, unless the app itself finished it. Its date is not touched: some drives refuse that.
  assert.deepEqual(listLoras(), [])
  const { mtimeMs } = fs.statSync(path.join(LORAS, 'paint.safetensors'))
  markDone(path.join(LORAS, 'paint.safetensors'))
  assert.deepEqual(listLoras().map(lora => lora.name), ['paint'])
  assert.equal(fs.statSync(path.join(LORAS, 'paint.safetensors')).mtimeMs, mtimeMs)
  for (const name of fs.readdirSync(LORAS)) fs.utimesSync(path.join(LORAS, name), new Date(1e12), new Date(1e12))
  const [damaged, paint] = listLoras(), fits = (lora, id) => loraFits(lora, findModel(id))
  assert.equal(paint.name, 'paint')
  assert.deepEqual(['flux2-klein-4b', 'flux2-klein-4b-small', 'qwen-image-2.1', 'z-image-turbo'].map(id => fits(paint, id)), [true, true, false, false])
  assert.equal(fits(damaged, 'flux2-klein-4b'), false)
  fs.rmSync(LORAS, { recursive: true })
})

test('only a newer version is announced, and no internet is no problem', async () => {
  const { findUpdate, isNewer, version } = await load('update.mjs')
  assert.deepEqual([isNewer('1.10', '1.9'), isNewer('2.0', '1.9.9'), isNewer('1.1', '1.1.0'), isNewer('1.0', '1.1')], [true, true, false, false])
  let answer = ''
  const site = http.createServer((req, res) => res.end(answer))
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${site.address().port}`
  answer = JSON.stringify({ version: '99.0', news: 'Something new.' })
  assert.deepEqual(await findUpdate(url), { version: '99.0', news: 'Something new.' })
  for (answer of [JSON.stringify({ version }), JSON.stringify({ version: '<b>99</b>' }), 'Not found']) assert.equal(await findUpdate(url), null)
  await new Promise(resolve => { site.closeAllConnections(); site.close(resolve) })
  assert.equal(await findUpdate(url), null)
  assert.equal(await findUpdate(''), null)
})

test('the speed report leaves out folder names', async () => {
  const { clean } = await load('speed.mjs')
  const text = clean('cannot open /home/sam/studio/models/a.gguf or /home/sam/b', [['/home/sam/studio', '<app>'], ['/home/sam', '<home>']])
  assert.equal(text, 'cannot open <app>/models/a.gguf or <home>/b')
})

test('several pictures download as one zip that opens', async () => {
  const gallery = await load('gallery.mjs'), { sendZip } = await load('zip.mjs')
  const first = gallery.saveImage(Buffer.from('first picture'), { seed: 21 }), second = gallery.saveImage(Buffer.from('second'), { seed: 22 })
  const files = gallery.savedFiles([first.file, second.file, first.file])
  assert.equal(files.length, 2)
  for (const wrong of [undefined, [], ['../data/settings.json'], [first.file, '20200101-000000-1.png']]) assert.throws(() => gallery.savedFiles(wrong), { status: 404 })
  const zip = path.join(root, 'pictures.zip'), out = fs.createWriteStream(zip)
  let length = 0
  out.writeHead = (status, headers) => { length = headers['Content-Length'] }
  const done = new Promise(resolve => out.on('close', resolve))
  await sendZip(out, files, 'Pictures')
  await done
  const data = fs.readFileSync(zip)
  assert.equal(data.length, length)
  assert.equal(data.readUInt16LE(data.length - 12), 2)
  const start = data.readUInt32LE(data.length - 6), at = data.readUInt32LE(start + 42), name = data.readUInt16LE(at + 26), size = data.readUInt32LE(at + 18)
  assert.equal(data.toString('latin1', at + 30, at + 30 + name), first.file)
  assert.equal(data.toString('latin1', at + 30 + name, at + 30 + name + size), 'first picture')
})

test('the setup page follows each step, a lost connection and a second engine', async () => {
  const { setupSteps } = await load('setup-steps.mjs')
  const part = path.join(root, 'engine.zip.part')
  let now = 0
  const steps = setupSteps('windows', () => now), tell = (...words) => steps.read(words.join('\t'))
  const row = i => { const { name, how, result } = steps.view().rows[i]; return [name, how, result] }
  assert.deepEqual(row(0), ['Looking for a graphics card', 'now', ''])
  tell('gpu', 'nvidia'); tell('plan', 'cuda,vulkan'); tell('engine', 'cuda'); tell('file', part, '4000000')
  assert.deepEqual(steps.view().rows.map(item => item.how), ['done', 'now', 'wait', 'wait', 'wait'])
  fs.writeFileSync(part, Buffer.alloc(1_000_000)); steps.view()
  now = 2000; fs.writeFileSync(part, Buffer.alloc(2_000_000))
  assert.deepEqual(steps.view().rows[1].bar, { part: .5, text: '2 MB of 4 MB', left: 'A few seconds left' })
  assert.equal(steps.accepts('retry'), false)
  tell('fails'); tell('engine', 'vulkan'); tell('fails'); tell('failed', 'No internet connection.')
  assert.equal(steps.view().rows.length, 4)
  assert.equal(steps.view().problem, 'No internet connection.')
  assert.deepEqual(row(1), ['Download the image engine', 'bad', 'Did not finish'])
  assert.equal(steps.accepts('yes'), false)
  assert.equal(steps.accepts('retry'), true)
  tell('retry'); tell('gpu', 'nvidia'); tell('plan', 'cuda,vulkan'); tell('engine', 'cuda'); tell('file', part, '4000000')
  // Setup gives a finished download its real name.
  fs.writeFileSync(part, Buffer.alloc(4_000_000)); fs.renameSync(part, part.slice(0, -5))
  assert.equal(steps.view().rows[1].bar.left, 'Checking the download…')
  tell('install')
  assert.deepEqual([row(1), row(2)], [['Image engine downloaded', 'done', '4 MB'], ['Installing…', 'now', '']])
  tell('test'); tell('ask', 'runtime')
  assert.equal(steps.accepts('yes'), true)
  tell('answered'); tell('works')
  assert.deepEqual([row(2), row(3), row(4)], [['Installed', 'done', ''], ['Tested on your graphics card', 'done', 'Works'], ['Add a backup engine', 'wait', '']])
  tell('engine', 'vulkan'); tell('test'); tell('fails'); tell('nonsense'); tell('constructor')
  assert.deepEqual(row(4), ['Add a backup engine', 'bad', 'Does not work here'])
  tell('ready')
  assert.equal(steps.view().title, 'Ready')
})

test('a model file is recognised by what is inside, used in place, and a link is checked before the download', async () => {
  const { inspectFile } = await load('modelfile.mjs'), links = await load('links.mjs'), studio = await load('studio.mjs'), models = await load('models.mjs')
  const pack = (shapes, cut = 0) => {
    let at = 0
    const head = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(shapes).map(([name, shape]) => [name, { dtype: 'F32', shape, data_offsets: [at, at += 4] }])))), size = Buffer.alloc(8)
    size.writeBigUInt64LE(BigInt(head.length))
    return Buffer.concat([size, head, Buffer.alloc(at - cut)])
  }
  const whole = width => ({ 'model.diffusion_model.input_blocks.1.1.transformer_blocks.0.attn2.to_k.weight': [320, width], 'cond_stage_model.a': [1], 'first_stage_model.a': [1] })
  const away = path.join(root, 'elsewhere'), put = (name, data) => { const file = path.join(away, name); fs.writeFileSync(file, data); return file }
  fs.mkdirSync(away, { recursive: true })
  for (const [width, family] of [[768, 'sd1'], [1024, 'sd2'], [2048, 'sdxl']]) assert.deepEqual(inspectFile(put(`${family}.safetensors`, pack(whole(width)))), { type: 'model', family })
  const lora = pack({ 'lora_unet_down_blocks_0_attentions_0_transformer_blocks_0_attn2_to_k.lora_down.weight': [4, 768] })
  assert.deepEqual(inspectFile(put('style.safetensors', lora)), { type: 'lora', family: 'sd1' })
  for (const [name, data, words] of [['cut', pack(whole(768), 4), /not complete/], ['page', Buffer.from('<!DOCTYPE html><html></html>'), /proper/], ['empty', Buffer.alloc(0), /proper/], ['flux', pack({ 'double_blocks.0.a': [1] }), /FLUX/], ['vae', pack({ 'decoder.a': [1] }), /not a picture model/]]) assert.match(inspectFile(put(`${name}.safetensors`, data)).problem, words, name)

  const mine = path.join(away, 'sd1.safetensors')
  assert.equal((await studio.useFile(mine)).type, 'model')
  const shown = () => studio.snapshot().models.find(item => item.id === `file:${mine}`)
  assert.equal(shown().installed, true)
  assert.equal(fs.existsSync(path.join(models.CUSTOM, 'sd1.safetensors')), false)
  await assert.rejects(studio.useFile(mine), { status: 409 })
  await assert.rejects(studio.useFile(path.join(away, 'flux.safetensors')), { status: 400 })
  await studio.removeFile(`file:${mine}`)
  assert.equal(shown(), undefined)
  assert.equal(fs.existsSync(mine), true)

  for (const wrong of ['', 'hello', 'http://example.com/a.safetensors', 'https://localhost/a.safetensors', 'https://192.168.1.1/a.safetensors', 'https://[::1]/a.safetensors', 'https://a:b@example.com/a.safetensors', 'file:///etc/hosts']) assert.throws(() => links.cleanLink(wrong), { status: 400 }, wrong)
  assert.equal(links.cleanLink('https://huggingface.co/me/it/blob/main/a.safetensors').pathname, '/me/it/resolve/main/a.safetensors')
  const files = { '/good.safetensors': pack(whole(768)), '/style.safetensors': lora, '/flux.safetensors': pack({ 'double_blocks.0.a': [1] }), '/a.zip': Buffer.from('PK') }
  const site = http.createServer((req, res) => {
    if (req.url === '/page') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>')
    if (req.url === '/private') return res.writeHead(401).end()
    const data = files[req.url]
    if (!data) return res.writeHead(404).end()
    const [from, to] = (/bytes=(\d+)-(\d*)/.exec(req.headers.range) || [0, 0, '']).slice(1).map(Number), part = data.subarray(from, (to || data.length) + 1)
    res.writeHead(206, { 'Content-Range': `bytes ${from}-${from + part.length - 1}/${data.length}` }).end(part)
  })
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${site.address().port}`
  links.rules.local = true
  try {
    for (const [route, words] of [['/page', /web page/], ['/private', /sign in/], ['/gone.safetensors', /no file/], ['/a.zip', /Only/], ['/flux.safetensors', /FLUX/]]) await assert.rejects(links.checkLink(url + route), { message: words }, route)
    const found = await studio.lookAtLink(`${url}/good.safetensors`)
    assert.deepEqual([found.file, found.type, found.size], ['good.safetensors', 'model', files['/good.safetensors'].length])
    await studio.addLink(found.url)
    const saved = path.join(models.CUSTOM, 'good.safetensors')
    for (let i = 0; i < 50 && !fs.existsSync(saved); i++) await new Promise(resolve => setTimeout(resolve, 50))
    assert.deepEqual(fs.readFileSync(saved), files['/good.safetensors'])
    await assert.rejects(links.checkLink(found.url), { status: 409 })
  } finally { links.rules.local = false; await new Promise(resolve => { site.closeAllConnections(); site.close(resolve) }) }
})
