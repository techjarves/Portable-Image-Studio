// Runs the server modules from a temporary copy, against a local download server that misbehaves on purpose.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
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
  await assert.rejects(startDownload(model('damaged', '/file', '0'.repeat(64)), () => {}), /damaged/)
  assert.ok(!fs.existsSync(saved('damaged')))
  assert.ok(!fs.existsSync(`${saved('damaged')}.part`))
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
  const child = spawn(process.execPath, [path.join(root, 'app', 'server', 'main.mjs')], { env: { ...process.env, PIS_NO_BROWSER: '1', PIS_PORT: '41977' } })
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
  const { modelMemory, cardMemory } = await load('engine.mjs')
  assert.equal(modelMemory('[I] Diffusion model weights: 4000.50 MiB --- a.cpp:1\n[I] Conditioner model weights: 5000.00 MiB\n[I] VAE weights: 999.50 MiB\n'), 10000 * 1048576)
  assert.equal(modelMemory('nothing here'), 0)
  assert.equal(cardMemory('12282\r\n'), 12282 * 1048576)
  assert.equal(cardMemory('24564\n24564\n'), 24564 * 1048576)
  assert.equal(cardMemory('12282\n24564\n'), null)
  assert.equal(cardMemory('[N/A]\n'), null)
  assert.equal(cardMemory(''), null)
})

test('a model is recommended only where it suits the memory', async () => {
  const { suits, allModels } = await load('models.mjs')
  const named = (engine, gb) => allModels().filter(item => suits(item, engine, gb * 2 ** 30)).map(item => item.id)
  for (const [engine, gb] of [['metal', 16], ['metal', 18], ['cpu', 15.5], ['cuda', 8], ['cuda', 12], ['cuda', 15.99]]) assert.deepEqual(named(engine, gb), ['flux2-klein-4b'], `${engine} ${gb}`)
  for (const [engine, gb] of [['metal', 23.5], ['metal', 24], ['metal', 128], ['cuda', 20], ['cuda', 23.99]]) assert.deepEqual(named(engine, gb), ['qwen-image-2.1'], `${engine} ${gb}`)
  for (const [engine, gb] of [['metal', 8], ['cuda', 6], ['vulkan', 0]]) assert.deepEqual(named(engine, gb), [], `${engine} ${gb}`)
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
