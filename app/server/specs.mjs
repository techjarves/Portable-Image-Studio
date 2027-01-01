// What this computer has to run a model with: a card with its own memory, graphics that share the computer's memory, or only the processor.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { OS } from './paths.mjs'

const GB = 2 ** 30
const system32 = name => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', name)
// Some of these tools report an error after a useful answer, so the text counts and the exit code does not.
const ask = (tool, args) => new Promise(resolve => execFile(tool, args, { timeout: 5000, windowsHide: true, encoding: 'utf8', maxBuffer: 1 << 22 }, (error, text) => resolve(text || '')))

// With several different cards it is not clear which one is used, so no size is given.
const only = sizes => { const all = new Set(sizes); return all.size === 1 ? [...all][0] : null }

export const nvidiaMemory = text => only(text.split(/\r?\n/).map(line => Number(line.trim())).filter(size => size > 0).map(size => size * 1048576))

// What an NVIDIA card is using right now, in bytes, and its driver version.
export async function nvidiaNow() {
  const text = await ask(OS === 'windows' ? system32('nvidia-smi.exe') : 'nvidia-smi', ['--query-gpu=memory.used,driver_version', '--format=csv,noheader,nounits'])
  const [used, driver] = text.split(/\r?\n/)[0].split(',').map(part => part.trim())
  return Number(used) > 0 && driver ? { used: Number(used) * 1048576, driver } : null
}

// Graphics built into the processor share its memory. The device name is the only thing every driver gives.
export function kindOf(engine, name) {
  if (engine === 'metal') return 'shared'
  if (engine === 'cuda') return 'card'
  if (engine !== 'vulkan' || /llvmpipe|softpipe|swiftshader|basic render/i.test(name)) return 'processor'
  const plain = name.replace(/\((?:r|tm)\)/gi, ' ').replace(/\s+/g, ' ')
  if (/vega (?:3|6|7|8|9|1[01])\b/i.test(plain)) return 'shared'
  return /nvidia|geforce|quadro|tesla|\b[rg]tx\b|radeon (?:rx|pro|vii|r[579] |hd )|firepro|instinct|\bmi\d{2,3}\b|\barc (?:pro )?[ab]\d{2,3}/i.test(plain) ? 'card' : 'shared'
}

// Windows keeps each card's name and memory size in the registry, under numbered keys.
export function registryMemory(names, sizes, device) {
  const read = (text, type) => new Map(text.split(/(?=^HKEY_)/m).map(block => [/^HKEY_.*$/m.exec(block)?.[0].trim(), new RegExp(`${type}\\s+(.+)`).exec(block)?.[1].trim()]).filter(([key, value]) => key && value))
  const named = read(names, 'REG_SZ'), found = [...read(sizes, 'REG_QWORD')].map(([key, value]) => [named.get(key), Number(value)]).filter(([, size]) => size > 0)
  const same = found.filter(([name]) => name && (device.includes(name) || name.includes(device)))
  return only((same.length ? same : found).map(([, size]) => size))
}

// AMD's Linux driver gives the size. For Intel cards, the widest window into the card's memory is as large as that memory.
export function linuxMemory(root = '/sys/class/drm') {
  const text = file => { try { return fs.readFileSync(file, 'utf8') } catch { return '' } }
  let cards = []
  try { cards = fs.readdirSync(root).filter(name => /^card\d+$/.test(name)) } catch { return null }
  return only(cards.map(card => {
    const dir = path.join(root, card, 'device'), amd = Number(text(path.join(dir, 'mem_info_vram_total')))
    if (amd) return amd
    if (text(path.join(dir, 'vendor')).trim() !== '0x8086') return 0
    return Math.max(0, ...text(path.join(dir, 'resource')).split('\n').map(line => line.split(' ').map(Number)).filter(([start, end]) => end > start).map(([start, end]) => end - start + 1))
  }).filter(size => size >= 2 * GB))
}

export async function readSpecs(engine, device = '') {
  const kind = kindOf(engine, device), memory = os.totalmem()
  if (kind !== 'card') return { kind, engine, memory, card: null }
  let card = null
  if (engine === 'cuda' || /nvidia|geforce|quadro|tesla|\b[rg]tx\b/i.test(device)) card = nvidiaMemory(await ask(OS === 'windows' ? system32('nvidia-smi.exe') : 'nvidia-smi', ['--query-gpu=memory.total', '--format=csv,noheader,nounits']))
  else if (OS === 'linux') card = linuxMemory()
  else if (OS === 'windows') {
    const key = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}'
    const [names, sizes] = await Promise.all(['DriverDesc', 'HardwareInformation.qwMemorySize'].map(value => ask(system32('reg.exe'), ['query', key, '/s', '/v', value])))
    card = registryMemory(names, sizes, device)
  }
  return { kind, engine, memory, card }
}
