import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { OS, ROOT, UI, driveProblem } from './paths.mjs'
import * as engine from './engine.mjs'
import * as gallery from './gallery.mjs'
import * as machine from './machine.mjs'
import * as studio from './studio.mjs'
import { sendZip } from './zip.mjs'

const FIRST_PORT = Number(process.env.PIS_PORT) || 41730
const APP = 'portable-image-studio'
const folderId = crypto.createHash('sha256').update(ROOT).digest('hex').slice(0, 16)
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' }
let port = 0

const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body)) }

async function readBody(req, limit = 80e6) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > limit) throw Object.assign(new Error('Those photos are too large.'), { status: 413 })
    chunks.push(chunk)
  }
  try { return chunks.length ? JSON.parse(Buffer.concat(chunks)) : {} } catch { throw Object.assign(new Error('Bad request.'), { status: 400 }) }
}

// Only this app's own page may talk to the server: other websites open in the same browser may not.
function allowed(req) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  if (!hosts.includes(req.headers.host)) return false
  const { origin } = req.headers
  if (origin && !hosts.some(host => origin === `http://${host}`)) return false
  const site = req.headers['sec-fetch-site']
  if (site === 'cross-site' || site === 'same-site') return req.headers['sec-fetch-mode'] === 'navigate' && req.method === 'GET'
  return req.method === 'GET' || req.headers['content-type']?.startsWith('application/json')
}

function sendFile(req, res, file, cache) {
  let info
  try { info = fs.statSync(file) } catch { return json(res, 404, { error: 'Not found' }) }
  if (!info.isFile()) return json(res, 404, { error: 'Not found' })
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': cache })
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

function events(req, res) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  const stop = studio.subscribe((type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`))
  const beat = setInterval(() => res.write(':\n\n'), 20000)
  req.on('close', () => { clearInterval(beat); stop() })
}

function openPath(target) {
  const [command, args] = { windows: ['explorer.exe', [target]], mac: ['open', [target]], linux: ['xdg-open', [target]] }[OS]
  spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

const routes = {
  'GET /api/hello': (req, res) => json(res, 200, { app: APP, folder: folderId }),
  'GET /api/state': (req, res) => json(res, 200, studio.snapshot()),
  'GET /api/events': events,
  'GET /api/images': (req, res) => json(res, 200, gallery.listImages()),
  'POST /api/generate': async req => studio.requestPictures(await readBody(req)),
  'POST /api/tune': async req => studio.requestTuning((await readBody(req)).modelId),
  'POST /api/cancel': async req => studio.cancel((await readBody(req)).id),
  'POST /api/settings': async req => studio.updateSettings(await readBody(req)),
  'POST /api/unload': () => studio.unload(),
  'POST /api/notice/clear': () => studio.clearNotice(),
  'POST /api/download': async req => studio.download((await readBody(req)).modelId),
  'POST /api/download/cancel': () => studio.cancelDownload(),
  'POST /api/images/delete': async req => gallery.deleteImage(String((await readBody(req)).file)),
  'POST /api/images/restore': async req => gallery.restoreImage(String((await readBody(req)).file)),
  'POST /api/images/zip': async (req, res) => sendZip(res, gallery.savedFiles((await readBody(req)).files), 'Pictures'),
  'POST /api/images/thumb': async req => { const { file, data } = await readBody(req, 1e6); gallery.saveThumb(String(file), data) },
  'POST /api/open-pictures': () => openPath(gallery.saveFolder()),
  'POST /api/pictures/choose': () => studio.choosePicturesFolder(),
  'POST /api/pictures/reset': () => studio.resetPicturesFolder(),
  'POST /api/models/refresh': async () => { await studio.refreshModels(); studio.clearNotice() },
}

let started
const ready = new Promise(resolve => { started = resolve })

const server = http.createServer(async (req, res) => {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
  res.setHeader('Referrer-Policy', 'no-referrer')
  try {
    if (!allowed(req)) return json(res, 403, { error: 'Not allowed' })
    const { pathname } = new URL(req.url, 'http://localhost')
    const route = routes[`${req.method} ${pathname}`]
    if (route) {
      // The page may ask before the app knows the computer and its models.
      if (pathname !== '/api/hello') await ready
      await route(req, res)
      if (!res.headersSent) json(res, 200, { ok: true })
      return
    }
    if (req.method !== 'GET' || pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' })
    if (pathname.startsWith('/images/') || pathname.startsWith('/thumbs/')) {
      const file = pathname.startsWith('/images/') ? gallery.imagePath(pathname.slice(8)) : gallery.thumbPath(pathname.slice(8))
      return file ? sendFile(req, res, file, 'private, max-age=31536000, immutable') : json(res, 404, { error: 'Not found' })
    }
    const file = path.join(UI, path.normalize(decodeURIComponent(pathname === '/' ? '/index.html' : pathname)))
    if (!file.startsWith(UI + path.sep)) return json(res, 404, { error: 'Not found' })
    sendFile(req, res, file, pathname.startsWith('/fonts/') ? 'max-age=604800' : 'no-cache')
  } catch (error) {
    const drive = driveProblem(error)
    if (!res.headersSent) json(res, error.status || (drive ? 507 : 500), { error: error.status ? error.message : drive || 'Something went wrong.' })
    if (!error.status) console.error(drive || error)
  }
})

function listen(wanted) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(wanted, '127.0.0.1', () => { server.removeListener('error', reject); port = server.address().port; resolve() })
  })
}

const openBrowser = url => { if (process.env.PIS_NO_BROWSER !== '1') openPath(url) }

process.on('exit', engine.killEngineNow)
for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(name, () => process.exit(0))

const running = () => fetch(`http://127.0.0.1:${FIRST_PORT}/api/hello`, { signal: AbortSignal.timeout(1500) }).then(r => r.json()).then(other => other?.app === APP && other.folder === folderId).catch(() => false)

if (process.argv.includes('--speed-test')) {
  if (await running()) {
    console.log('\n  Close Portable Image Studio first, then run the speed test again.\n')
    process.exit(0)
  }
  const { speedTest } = await import('./speed.mjs')
  await speedTest()
  process.exit(0)
}

try { await listen(FIRST_PORT) } catch (error) {
  if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error
  if (await running()) {
    console.log('  Portable Image Studio is already running. Opening it in your browser.')
    openBrowser(`http://127.0.0.1:${FIRST_PORT}`)
    process.exit(0)
  }
  await listen(0)
}

machine.identify(engine.detectDevice())
await studio.refreshModels()
studio.addSamples()
started()
studio.preload()

const url = `http://127.0.0.1:${port}`
console.log(`\n  Portable Image Studio is ready: ${url}\n  Keep this window open while you use it. Close it to stop.\n`)
openBrowser(url)
