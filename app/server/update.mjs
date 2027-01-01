// Looks on GitHub once a day for a newer version. Nothing about the person or their pictures is sent, and nothing is downloaded.
import path from 'node:path'
import { ROOT, readJson } from './paths.mjs'

const SOURCE = process.env.PIS_UPDATE_URL ?? 'https://raw.githubusercontent.com/techjarves/Portable-Image-Studio/main/app/version.json'
const valid = version => typeof version === 'string' && /^\d{1,4}(\.\d{1,4}){1,2}$/.test(version)

export const version = readJson(path.join(ROOT, 'app', 'version.json'), {}).version || '1.0'

export function isNewer(theirs, ours) {
  const a = theirs.split('.').map(Number), b = ours.split('.').map(Number)
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0)
  return false
}

// Without internet this stays quiet: the app works offline.
export async function findUpdate(source = SOURCE) {
  if (!source) return null
  try {
    const answer = await fetch(source, { signal: AbortSignal.timeout(8000), cache: 'no-store' })
    if (!answer.ok) return null
    const latest = JSON.parse((await answer.text()).slice(0, 5000))
    return valid(latest.version) && isNewer(latest.version, version) ? { version: latest.version, news: String(latest.news || '').slice(0, 200) } : null
  } catch { return null }
}

export function watchForUpdate(tell) {
  const look = async () => { const update = await findUpdate(); if (update) tell(update) }
  look()
  setInterval(look, 24 * 3600 * 1000).unref()
}
