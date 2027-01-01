// The setup page. setup.ps1 and setup.sh start it once Node.js is installed, and write their steps to a file.
//   node setup.mjs <steps file> <process id of setup>
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { DATA, OS, RUNTIME, readJson, writeJson } from './paths.mjs'
import { setupSteps } from './setup-steps.mjs'
import { FIRST_PORT, allowed, json, listen, openBrowser, protect, readBody, sendPage, startEvents } from './web.mjs'

const [stepsFile, parent] = [process.argv[2], Number(process.argv[3])]
const steps = setupSteps(OS), viewers = new Set()
const theme = readJson(path.join(DATA, 'settings.json'), {}).theme || 'system'
let port = 0, offset = 0, unread = '', sent = '', watched = Date.now()

const message = () => `data: ${JSON.stringify({ theme, ...steps.view() })}\n\n`

const server = http.createServer(async (req, res) => {
  protect(res)
  try {
    if (!allowed(req, port)) return json(res, 403, { error: 'Not allowed' })
    const { pathname } = new URL(req.url, 'http://localhost')
    if (req.method === 'GET' && pathname === '/api/setup') {
      startEvents(res)
      // The page comes back quickly after this server stops. By then the app answers.
      res.write(`retry: 500\n${message()}`)
      viewers.add(res)
      req.on('close', () => { viewers.delete(res); watched = Date.now() })
      return
    }
    if (req.method === 'POST' && pathname === '/api/setup/answer') {
      const { answer } = await readBody(req, 1000)
      if (!steps.accepts(answer)) return json(res, 409, { error: 'Nothing was asked.' })
      fs.writeFileSync(`${stepsFile}.answer`, answer)
      return json(res, 200, { ok: true })
    }
    if (req.method !== 'GET' || pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found' })
    sendPage(req, res, pathname, '/setup.html')
  } catch (error) {
    if (!res.headersSent) json(res, error.status || 500, { error: 'Something went wrong.' })
  }
})

// Reads the lines added since the last time. True when setup says it is over.
function readSteps() {
  let data
  try {
    const file = fs.openSync(stepsFile, 'r')
    try { data = Buffer.alloc(fs.fstatSync(file).size - offset); if (data.length) fs.readSync(file, data, 0, data.length, offset) } finally { fs.closeSync(file) }
  } catch { return false }
  // Only whole lines, so a letter of more than one byte is never cut.
  const end = data.lastIndexOf(10) + 1
  offset += end
  let over = false
  for (const line of data.toString('utf8', 0, end).split('\n')) { if (line.trim() === 'end') over = true; else if (line) steps.read(line) }
  return over
}

const alive = id => { try { process.kill(id, 0); return true } catch (error) { return error.code === 'EPERM' } }

function tick() {
  const over = readSteps(), next = message()
  if (next !== sent) { sent = next; for (const res of viewers) res.write(next) }
  if (over) {
    // The app takes over this address, so the open page can carry on.
    try { writeJson(path.join(RUNTIME, 'setup-page.json'), { port, time: Date.now() }) } catch { /* then the app opens a new page */ }
    for (const res of viewers) res.end()
    setTimeout(() => process.exit(0), 50)
    return
  }
  // Nobody can answer: stop, and setup asks or reports in its own window instead.
  if (viewers.size) watched = Date.now()
  if (!alive(parent) || (steps.failed && Date.now() - watched > 20000)) process.exit(0)
  setTimeout(tick, 300)
}

try { port = await listen(server, FIRST_PORT) } catch { port = await listen(server, 0) }
const url = `http://127.0.0.1:${port}`
console.log(`\n  Setup continues in your browser: ${url}\n  Keep this window open.\n`)
openBrowser(url)
tick()
