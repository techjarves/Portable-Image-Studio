// Finds the main colour of a picture, which tints the screen behind it.
const linear = v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4
function oklab(r, g, b) {
  [r, g, b] = [linear(r), linear(g), linear(b)]
  const l = Math.cbrt(.4122214708 * r + .5363325363 * g + .0514459085 * b)
  const m = Math.cbrt(.2119034982 * r + .6806995451 * g + .1073969566 * b)
  const s = Math.cbrt(.0883024619 * r + .2817188376 * g + .6299787005 * b)
  return [.2104542553 * l + .793617785 * m - .0040720468 * s, 1.9779984951 * l - 2.428592205 * m + .4505937099 * s, .0259040371 * l + .7827717662 * m - .808675766 * s]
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
