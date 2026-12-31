import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const LIMIT = 4e9 // The plain zip format stops at 4 GB.

// Sends files as one zip. Pictures are already compressed, so they are stored as they are.
export async function sendZip(res, files, title) {
  let total = 22
  for (const file of files) total += fs.statSync(file).size + 76 + 2 * Buffer.byteLength(path.basename(file))
  if (total > LIMIT || files.length > 65535) throw Object.assign(new Error('That is too much for one download. Select fewer pictures.'), { status: 400 })
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': total, 'Content-Disposition': `attachment; filename="${title}.zip"`, 'Cache-Control': 'no-store' })
  const write = async chunk => { if (res.destroyed) return; if (!res.write(chunk)) await Promise.race([once(res, 'drain'), once(res, 'close')]) }
  const index = []
  let offset = 0
  for (const file of files) {
    if (res.destroyed) return
    const data = await fs.promises.readFile(file), made = fs.statSync(file).mtime, name = Buffer.from(path.basename(file))
    const about = Buffer.alloc(26)
    about.writeUInt16LE(20, 0) // version needed
    about.writeUInt16LE(0x800, 2) // names are UTF-8
    about.writeUInt16LE(made.getHours() << 11 | made.getMinutes() << 5 | made.getSeconds() >> 1, 6)
    about.writeUInt16LE(Math.max(0, made.getFullYear() - 1980) << 9 | made.getMonth() + 1 << 5 | made.getDate(), 8)
    about.writeUInt32LE(zlib.crc32(data), 10)
    about.writeUInt32LE(data.length, 14)
    about.writeUInt32LE(data.length, 18)
    about.writeUInt16LE(name.length, 22)
    const place = Buffer.alloc(14)
    place.writeUInt32LE(offset, 10)
    index.push(Buffer.from('PK\x01\x02\x14\x00', 'latin1'), about, place, name)
    await write(Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), about, name]))
    await write(data)
    offset += 30 + name.length + data.length
  }
  const list = Buffer.concat(index), end = Buffer.alloc(22)
  end.write('PK\x05\x06', 0, 'latin1')
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(list.length, 12)
  end.writeUInt32LE(offset, 16)
  await write(list)
  res.end(end)
}
