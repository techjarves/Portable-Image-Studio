// What the app and the setup page share: who may ask, sending files, and opening the browser.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { OS, UI } from './paths.mjs'

export const FIRST_PORT = Number(process.env.PIS_PORT) || 41730
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' }

export const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(body)) }

export async function readBody(req, limit = 80e6) {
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
export function allowed(req, port) {
  const hosts = [`127.0.0.1:${port}`, `localhost:${port}`]
  if (!hosts.includes(req.headers.host)) return false
  const { origin } = req.headers
  if (origin && !hosts.some(host => origin === `http://${host}`)) return false
  const site = req.headers['sec-fetch-site']
  if (site === 'cross-site' || site === 'same-site') return req.headers['sec-fetch-mode'] === 'navigate' && req.method === 'GET'
  return req.method === 'GET' || req.headers['content-type']?.startsWith('application/json')
}

export function protect(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'")
  res.setHeader('Referrer-Policy', 'no-referrer')
}

export function sendFile(req, res, file, cache) {
  let info
  try { info = fs.statSync(file) } catch { return json(res, 404, { error: 'Not found' }) }
  if (!info.isFile()) return json(res, 404, { error: 'Not found' })
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': info.size, 'Cache-Control': cache })
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res)
}

// A file of the page itself. The address / shows the page named by home.
export function sendPage(req, res, pathname, home) {
  const file = path.join(UI, path.normalize(decodeURIComponent(pathname === '/' ? home : pathname)))
  if (!file.startsWith(UI + path.sep)) return json(res, 404, { error: 'Not found' })
  sendFile(req, res, file, pathname.startsWith('/fonts/') ? 'max-age=604800' : 'no-cache')
}

export const startEvents = res => res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })

// Resolves to the port in use. 0 means any free one.
export function listen(server, wanted) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(wanted, '127.0.0.1', () => { server.removeListener('error', reject); resolve(server.address().port) })
  })
}

export function openPath(target) {
  const [command, args] = { windows: ['explorer.exe', [target]], mac: ['open', [target]], linux: ['xdg-open', [target]] }[OS]
  spawn(command, args, { detached: true, stdio: 'ignore' }).on('error', () => {}).unref()
}

export const openBrowser = url => { if (process.env.PIS_NO_BROWSER !== '1') openPath(url) }
