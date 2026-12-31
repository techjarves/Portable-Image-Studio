// Turns a picture into the sheet's colour, and works out how strongly the letters need tinting to stay readable.
const linear = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
function oklab(r, g, b) {
  [r, g, b] = [linear(r), linear(g), linear(b)]
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459085 * b)
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b)
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b)
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s]
}
const brightness = ([r, g, b]) => .2126 * linear(r) + .7152 * linear(g) + .0722 * linear(b)

const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
function rgbOf(css) {
  probe.clearRect(0, 0, 1, 1)
  probe.fillStyle = css
  probe.fillRect(0, 0, 1, 1)
  return [...probe.getImageData(0, 0, 1, 1).data].slice(0, 3)
}

export function pixels(image) {
  const width = 48
  const height = Math.max(8, Math.round(width * image.naturalHeight / image.naturalWidth))
  const context = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d')
  context.drawImage(image, 0, 0, width, height)
  return { width, height, data: context.getImageData(0, 0, width, height).data }
}

export function hueOf({ data }) {
  const bins = Array.from({ length: 24 }, () => [0, 0, 0])
  for (let i = 0; i < data.length; i += 4) {
    const [l, a, b] = oklab(data[i], data[i + 1], data[i + 2])
    const weight = Math.hypot(a, b) ** 1.5 * (l > .2 ? 1 : .3)
    const bin = bins[Math.floor((Math.atan2(b, a) / Math.PI + 1) * 12) % 24]
    bin[0] += weight; bin[1] += a * weight; bin[2] += b * weight
  }
  const top = bins.reduce((x, y) => y[0] > x[0] ? y : x)
  return top[0] < .5 ? 30 : Math.round((Math.atan2(top[2], top[1]) * 180 / Math.PI + 360) % 360)
}

// Smallest tint that keeps almost all of the picture behind the words readable against the sheet:
// 3:1 for large letters, 4.5:1 once a long prompt makes them small.
export function veilFor({ width, height, data }, area, need) {
  const style = getComputedStyle(document.documentElement)
  const sheet = brightness(rgbOf(style.getPropertyValue('--sheet')))
  const tint = rgbOf(style.getPropertyValue('--veil-ink'))
  const scale = Math.max(innerWidth / width, innerHeight / height)
  const x0 = (innerWidth - width * scale) / 2, y0 = (innerHeight - height * scale) / 2
  const seen = []
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = x0 + x * scale, py = y0 + y * scale
    if (px < 0 || px > innerWidth || py < area.top || py > area.bottom) continue
    const i = (y * width + x) * 4
    seen.push([data[i], data[i + 1], data[i + 2]])
  }
  const search = (colors, limit) => { for (let veil = .04; veil < limit; veil += .04) {
    const clear = colors.filter(color => {
      const mixed = brightness(color.map((v, i) => v * (1 - veil) + tint[i] * veil))
      return (Math.max(mixed, sheet) + .05) / (Math.min(mixed, sheet) + .05) >= need
    })
    if (clear.length >= colors.length * .95) return veil
  } }
  // The plain picture is best. Where it is too close to the sheet, blend it with itself first:
  // darker on the light sheet, lighter on the dark one.
  const plain = search(seen, .22)
  if (plain) return { veil: plain, blend: 'normal' }
  const dark = document.documentElement.dataset.mode === 'dark'
  const deepen = dark ? v => 255 - (255 - v) ** 2 / 255 : v => v * v / 255
  return { veil: search(seen.map(color => color.map(deepen)), .95) || .95, blend: dark ? 'screen' : 'multiply' }
}
