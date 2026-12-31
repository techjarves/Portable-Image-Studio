// Small ZIP reader for setup.sh, for computers without a ZIP tool and for drives
// that cannot hold symlinks (links are written as real copies of their target).
//   node unzip.mjs <zip> <folder>          extract
//   node unzip.mjs --check <zip> <folder>  fail unless every file was extracted
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream/promises'

const MAX32 = 0xffffffff

function readAt(fd, position, length) {
  const buffer = Buffer.alloc(length)
  let done = 0
  while (done < length) {
    const count = fs.readSync(fd, buffer, done, length - done, position + done)
    if (count === 0) throw new Error('The ZIP file ends too early.')
    done += count
  }
  return buffer
}

function readEntries(fd) {
  const fileSize = fs.fstatSync(fd).size
  const tailStart = Math.max(0, fileSize - 65557)
  const tail = readAt(fd, tailStart, fileSize - tailStart)
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  if (end < 0) throw new Error('This is not a ZIP file.')
  let count = tail.readUInt16LE(end + 10)
  let size = tail.readUInt32LE(end + 12)
  let offset = tail.readUInt32LE(end + 16)

  const locator = end - 20
  if (locator >= 0 && tail.readUInt32LE(locator) === 0x07064b50) {
    const end64 = readAt(fd, Number(tail.readBigUInt64LE(locator + 8)), 56)
    count = Number(end64.readBigUInt64LE(32))
    size = Number(end64.readBigUInt64LE(40))
    offset = Number(end64.readBigUInt64LE(48))
  }

  const directory = readAt(fd, offset, size)
  const entries = []
  let at = 0
  for (let i = 0; i < count; i++) {
    if (directory.readUInt32LE(at) !== 0x02014b50) throw new Error('The ZIP file is damaged.')
    const nameLength = directory.readUInt16LE(at + 28)
    const extraLength = directory.readUInt16LE(at + 30)
    const commentLength = directory.readUInt16LE(at + 32)
    const nameEnd = at + 46 + nameLength
    const entry = {
      name: directory.toString('utf8', at + 46, nameEnd).replaceAll('\\', '/'),
      encrypted: (directory.readUInt16LE(at + 8) & 1) === 1,
      method: directory.readUInt16LE(at + 10),
      packed: directory.readUInt32LE(at + 20),
      size: directory.readUInt32LE(at + 24),
      header: directory.readUInt32LE(at + 42),
      isLink: directory[at + 5] === 3 && ((directory.readUInt32LE(at + 38) >>> 16) & 0o170000) === 0o120000,
    }
    // Large archives keep the real numbers in the ZIP64 extra field.
    for (let x = nameEnd; x + 4 <= nameEnd + extraLength; ) {
      const id = directory.readUInt16LE(x)
      const length = directory.readUInt16LE(x + 2)
      if (id === 1) {
        let value = x + 4
        for (const key of ['size', 'packed', 'header']) {
          if (entry[key] !== MAX32) continue
          entry[key] = Number(directory.readBigUInt64LE(value))
          value += 8
        }
      }
      x += 4 + length
    }
    if (!entry.name.endsWith('/')) entries.push(entry)
    at = nameEnd + extraLength + commentLength
  }
  return entries
}

function insideFolder(folder, name) {
  const full = path.resolve(folder, name)
  if (!full.startsWith(path.resolve(folder) + path.sep)) throw new Error(`Unsafe path in ZIP: ${name}`)
  return full
}

function dataStart(fd, entry) {
  const local = readAt(fd, entry.header, 30)
  return entry.header + 30 + local.readUInt16LE(26) + local.readUInt16LE(28)
}

function linkText(fd, entry) {
  const data = readAt(fd, dataStart(fd, entry), entry.packed)
  return (entry.method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8')
}

// Follow links inside the archive until a real file is found.
function realEntry(fd, byName, entry) {
  let current = entry
  for (let hops = 0; current?.isLink && hops < 10; hops++) {
    current = byName.get(path.posix.join(path.posix.dirname(current.name), linkText(fd, current)))
  }
  if (!current || current.isLink) throw new Error(`Broken link in ZIP: ${entry.name}`)
  return current
}

async function writeFile(fd, zip, entry, target) {
  if (entry.encrypted || (entry.method !== 0 && entry.method !== 8)) {
    throw new Error(`Unsupported ZIP entry: ${entry.name}`)
  }
  fs.mkdirSync(path.dirname(target), { recursive: true })
  if (entry.packed === 0) {
    fs.writeFileSync(target, '')
  } else {
    const start = dataStart(fd, entry)
    const steps = [fs.createReadStream(zip, { start, end: start + entry.packed - 1 })]
    if (entry.method === 8) steps.push(zlib.createInflateRaw())
    await pipeline(...steps, fs.createWriteStream(target))
  }
  if (fs.statSync(target).size !== entry.size) throw new Error(`Wrong size after extracting: ${entry.name}`)
}

const args = process.argv.slice(2)
const checkOnly = args[0] === '--check'
if (checkOnly) args.shift()
const [zip, folder] = args

try {
  if (!zip || !folder) throw new Error('Usage: node unzip.mjs [--check] <zip> <folder>')
  const fd = fs.openSync(zip, 'r')
  const entries = readEntries(fd)
  const byName = new Map(entries.map((entry) => [entry.name, entry]))
  for (const entry of entries) {
    const target = insideFolder(folder, entry.name)
    const source = realEntry(fd, byName, entry)
    if (!checkOnly) await writeFile(fd, zip, source, target)
    else if (fs.statSync(target).size !== source.size) throw new Error(`Not extracted correctly: ${entry.name}`)
  }
  fs.closeSync(fd)
} catch (error) {
  if (!checkOnly) console.error(error.message)
  process.exitCode = 1
}
