// Adding a model or LoRA from a link. The start of the file is read and checked before anything is downloaded.
import fs from 'node:fs'
import path from 'node:path'
import { MODELS } from './paths.mjs'
import { request } from './downloads.mjs'
import { KINDS, inspect } from './modelfile.mjs'

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }) }
// Tests use a server on this computer.
export const rules = { local: false }

export function cleanLink(text) {
  let url
  try { url = new URL(String(text).trim()) } catch { fail('Paste a full link that starts with https://') }
  if (rules.local) return url
  if (url.protocol !== 'https:') fail('Use a link that starts with https://')
  // Links to this computer or the home network are not download sites.
  if (!url.hostname.includes('.') || /^[\d.]+$|^\[|\.(local|localhost|internal|lan|home)$/i.test(url.hostname)) fail('Use a link to a public website.')
  if (url.username || url.password) fail('Use a link without a name or password in it.')
  // The page about a file on Hugging Face, turned into the file itself.
  if (url.hostname === 'huggingface.co') url.pathname = url.pathname.replace(/^(\/[^/]+\/[^/]+)\/blob\//, '$1/resolve/')
  return url
}

function fileName(response, url) {
  const said = response.headers['content-disposition'] || '', coded = /filename\*=(?:UTF-8)?''([^;]+)/i.exec(said)?.[1]
  let name = /filename="?([^";]+)/i.exec(said)?.[1] || url.pathname.split('/').pop()
  try { name = decodeURIComponent(coded || name) } catch { /* it stays as it is */ }
  return name.split(/[\\/]/).pop().replace(/[<>:"|?*\u0000-\u001f]/g, '-').replace(/^[.\s]+|[.\s]+$/g, '').slice(-120)
}

async function firstBytes(url, count, seen) {
  const response = await request(url.href, { signal: AbortSignal.timeout(30000), headers: { Range: `bytes=0-${count - 1}` } }, 5, seen)
  try {
    const { statusCode: status, headers } = response
    if (status === 401 || status === 403) fail('This site asks you to sign in first. Download the file in your browser, then choose Use a file.')
    if (status === 404 || status === 410) fail('There is no file at this link.')
    if (![200, 206].includes(status)) fail(`The site answered with error ${status}. Try again later.`)
    if (/text\/html/i.test(headers['content-type'] || '')) fail('This link opens a web page, not a file. On that page, copy the link of its download button.')
    const size = Number(status === 206 ? /\/(\d+)$/.exec(headers['content-range'] || '')?.[1] : headers['content-length'])
    if (!size) fail('The site does not say how big this file is, so it cannot be downloaded here.')
    const chunks = []
    let have = 0
    for await (const chunk of response) { chunks.push(chunk); have += chunk.length; if (have >= Math.min(count, size)) break }
    return { start: Buffer.concat(chunks).subarray(0, count), size, name: fileName(response, url) }
  } finally { response.destroy() }
}

// What is behind a link: { url, file, folder, name, size, type, label, site, sha256 }.
export async function checkLink(text) {
  const url = cleanLink(text), seen = []
  let first
  try {
    first = await firstBytes(url, 8, seen)
    if (!/\.(safetensors|gguf)$/i.test(first.name)) fail('Only .safetensors and .gguf files can be added from a link.')
    const found = await inspect(async count => count <= 8 ? first.start : (await firstBytes(url, count)).start, first.size)
    if (found.problem) fail(found.problem)
    if (found.type === 'lora' && !/\.safetensors$/i.test(first.name)) fail('A LoRA has to be a .safetensors file.')
    const folder = found.type === 'lora' ? 'loras' : 'custom'
    if (fs.existsSync(path.join(MODELS, folder, first.name))) fail(`You already have ${first.name}.`, 409)
    // Hugging Face says what the finished file has to add up to.
    const sha256 = seen.filter(({ host }) => /(^|\.)huggingface\.co$/.test(host)).map(({ headers }) => /^"?([0-9a-f]{64})"?$/.exec(headers['x-linked-etag'] || '')?.[1]).find(Boolean)
    return { url: url.href, file: first.name, folder, name: first.name.replace(/\.[^.]+$/, ''), size: first.size, type: found.type, label: found.type === 'lora' ? 'LoRA' : `${KINDS[found.family]} model`, site: url.hostname, sha256 }
  } catch (error) {
    if (error.status) throw error
    fail('The site cannot be reached. Check the link and the internet connection.', 502)
  }
}
