import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { ROOT, RUNTIME, driveProblem, readJson } from './paths.mjs'
import * as engine from './engine.mjs'
import * as gallery from './gallery.mjs'
import * as machine from './machine.mjs'
import { LORAS } from './loras.mjs'
import { CUSTOM } from './models.mjs'
import * as studio from './studio.mjs'
import { watchForUpdate } from './update.mjs'
import { FIRST_PORT, allowed, json, listen, openBrowser, openPath, protect, readBody, sendFile, sendPage, startEvents } from './web.mjs'
import { sendZip } from './zip.mjs'

const APP = 'portable-image-studio'
const folderId = crypto.createHash('sha256').update(ROOT).digest('hex').slice(0, 16)
let port = 0

function events(req, res) {
  startEvents(res)
  const stop = studio.subscribe((type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify(data)}\n\n`))
  const beat = setInterval(() => res.write(':\n\n'), 20000)
  req.on('close', () => { clearInterval(beat); stop() })
}

// Setup ran just now on this port, and its page may still be open. It asks here again, and then shows the app.
const setupPage = readJson(path.join(RUNTIME, 'setup-page.json'), null)
fs.rmSync(path.join(RUNTIME, 'setup-page.json'), { force: true })
const handover = setupPage && Math.abs(Date.now() - setupPage.time) < 60000 ? setupPage.port : 0
let pageCame
const pageBack = new Promise(resolve => { pageCame = resolve })

const showFolder = dir => { fs.mkdirSync(dir, { recursive: true }); openPath(dir) }
const routes = {
  'GET /api/setup': async (req, res) => { pageCame(true); await ready; startEvents(res).end('event: app\ndata: {}\n\n') },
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
  'POST /api/models/add-file': async (req, res) => json(res, 200, await studio.addFile()),
  'POST /api/models/remove-file': async req => studio.removeFile(String((await readBody(req)).id)),
  'POST /api/link/check': async (req, res) => json(res, 200, await studio.lookAtLink((await readBody(req)).url)),
  'POST /api/link/download': async req => studio.addLink(String((await readBody(req)).url)),
  'POST /api/models/look': async (req, res) => json(res, 200, await studio.lookForModels()),
  'POST /api/models/open-folder': () => showFolder(CUSTOM),
  'POST /api/loras/open-folder': () => showFolder(LORAS),
}

let started
const ready = new Promise(resolve => { started = resolve })

const server = http.createServer(async (req, res) => {
  protect(res)
  try {
    if (!allowed(req, port)) return json(res, 403, { error: 'Not allowed' })
    const { pathname } = new URL(req.url, 'http://localhost')
    const route = routes[`${req.method} ${pathname}`]
    if (route) {
      // The page may ask before the app knows the computer and its models.
      if (!['/api/hello', '/api/setup'].includes(pathname)) await ready
      await route(req, res)
      if (!res.headersSent) json(res, 200, { ok: true })
      return
    }
    if (req.method !== 'GET' || pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' })
    if (pathname.startsWith('/images/') || pathname.startsWith('/thumbs/')) {
      const file = pathname.startsWith('/images/') ? gallery.imagePath(pathname.slice(8)) : gallery.thumbPath(pathname.slice(8))
      return file ? sendFile(req, res, file, 'private, max-age=31536000, immutable') : json(res, 404, { error: 'Not found' })
    }
    sendPage(req, res, pathname, '/index.html')
  } catch (error) {
    const drive = driveProblem(error)
    if (!res.headersSent) json(res, error.status || (drive ? 507 : 500), { error: error.status ? error.message : drive || 'Something went wrong.' })
    if (!error.status) console.error(drive || error)
  }
})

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

async function showRunning() {
  if (!await running()) return
  console.log('  Portable Image Studio is already running. Opening it in your browser.')
  openBrowser(`http://127.0.0.1:${FIRST_PORT}`)
  process.exit(0)
}

if (handover && handover !== FIRST_PORT) await showRunning()
try { port = await listen(server, handover || FIRST_PORT) } catch (error) {
  if (error.code !== 'EADDRINUSE' && error.code !== 'EACCES') throw error
  await showRunning()
  port = await listen(server, 0)
}

machine.identify(engine.detectDevice())
await studio.refreshModels()
studio.addSamples()
started()
studio.preload()
watchForUpdate(studio.tellUpdate)

const url = `http://127.0.0.1:${port}`
console.log(`\n  Portable Image Studio is ready: ${url}\n  Keep this window open while you use it. Close it to stop.\n`)
if (!handover || !await Promise.race([pageBack, new Promise(resolve => setTimeout(resolve, 3000))])) openBrowser(url)
