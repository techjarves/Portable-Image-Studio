// How well each model suits this computer. The sizes in the catalogue were measured, in GB:
// `run` is the most a picture takes, `most` includes photo edits, and `low` is the most in low-memory mode.
const GB = 2 ** 30
// The system and other apps need the rest. A graphics card keeps a little for the screen.
const SHARE = .65, PROCESSOR_SHARE = .7, SCREEN = .7, SMALLEST_CARD = 3

// The limit leaves space for what the engine holds outside it, which was up to 3.3 GB.
const lowMode = room => ['--max-vram', String(Math.max(3, Math.floor(room - 3))), '--params-backend', 'disk']

// level: 'good', 'could' or 'no'. whole: it fits without low-memory mode. args: what the engine needs to make it fit.
export function judge(model, specs) {
  const size = model.memory
  if (!size || (specs.kind === 'card' && !specs.card)) return null
  const room = specs.memory / GB * SHARE, no = { level: 'no', whole: false, note: 'Needs more memory than this computer has.', args: [] }
  if (specs.kind === 'processor') return size.run <= specs.memory / GB * PROCESSOR_SHARE ? { level: 'could', whole: true, note: 'Very slow without a graphics card.', args: [] } : no
  if (specs.kind === 'shared') {
    // Graphics built into a PC's processor are far slower than a Mac's, so only the quick model works well on them.
    const slow = specs.engine !== 'metal' && !model.quick
    if (size.most <= room) return { level: slow ? 'could' : 'good', whole: true, note: slow ? 'Slow on built-in graphics.' : '', args: [] }
    return size.low <= room ? { level: 'could', whole: false, note: 'Loads in parts to fit, so it is slower.', args: lowMode(room) } : no
  }
  const card = specs.card / GB - SCREEN
  if (size.run <= card) return { level: 'good', whole: true, note: '', args: [] }
  if (card < SMALLEST_CARD - SCREEN) return no
  const note = 'Bigger than the graphics card’s memory, so it is slower.'
  // The engine keeps what does not fit on the card in the computer's memory, or reads it from the drive when that is short too.
  if (size.run - card <= room) return { level: 'could', whole: false, note, args: [] }
  return size.low <= room ? { level: 'could', whole: false, note, args: ['--params-backend', 'disk'] } : no
}

// The best model for this computer, and the list to show. The small version of a model stands in for the normal one
// only where the normal one does not fit whole; other computers never see it.
export function advise(models, specs) {
  const fits = new Map(models.map(model => [model.id, judge(model, specs)]))
  const small = models.find(model => model.replaces), normal = small && fits.get(small.replaces)
  const swap = !!normal && !normal.whole
  const list = models.filter(model => swap ? model.id !== small.replaces : !model.replaces)
  const at = level => list.filter(model => fits.get(model.id)?.level === level)
  const best = at('good')[0] || at('could').find(model => model.quick) || at('could')[0] || null
  return { list, fits, recommended: best?.id ?? null }
}
